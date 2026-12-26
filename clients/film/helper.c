/* First paused jump (#349). See film.h for the inherited descriptors.
 * One reader keeps taking goals and returns while the decoder is busy. */
#include "film.h"
#include <pthread.h>
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/imgutils.h>

enum { MAX_SLOTS = 64 };
static FilmMessage limits;
static uint8_t *blocks, *pixels;

/* Never hold the lock across socket I/O. A zero picture number means free. */
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;
static FilmMessage goal, answer;
static uint64_t outstanding[MAX_SLOTS], wanted_run;
static int64_t wanted = -1;

static void put(FilmMessage m, int flags) {
    m.version = FILM_VERSION;
    ssize_t n;
    do n = send(FILM_SOCKET_FD, &m, sizeof m, flags | MSG_NOSIGNAL); while (n < 0 && errno == EINTR);
    if (n != sizeof m) _exit(1);
}

static FilmMessage take(void) {
    FilmMessage m;
    ssize_t n;
    do n = recv(FILM_SOCKET_FD, &m, sizeof m, MSG_TRUNC); while (n < 0 && errno == EINTR);
    if (!n) _exit(0);
    if (n != sizeof m || m.version != FILM_VERSION) _exit(1);
    return m;
}

static void back(FilmMessage m, int flags) {
    put((FilmMessage){ .kind = FILM_BACK, .run = m.run, .back = {m.have.loan} }, flags);
}

static void trouble(uint64_t run, unsigned code) {
    put((FilmMessage){ .kind = FILM_TROUBLE, .run = run,
        .trouble = {run ? FILM_THIS_RUN : FILM_WHOLE, code} }, 0);
}

/* A late HAVE still owes a BACK. Never give an old run's bytes to a new one. */
static void receive(FilmMessage m) {
    int give_back = 0;
    pthread_mutex_lock(&lock);
    switch (m.kind) {
    case FILM_GOAL:
        if (m.run > goal.run) goal = m;
        break;
    case FILM_SHOW:
        if (m.run == goal.run) goal.goal.show = 1;
        break;
    case FILM_FREE:
        for (unsigned i = 0; i < limits.open.pictures; ++i)
            if (m.release.picture == outstanding[i]) outstanding[i] = 0;
        break;
    case FILM_HAVE:
        if (!m.have.loan || m.have.slot >= limits.open.blocks || m.have.valid > FILM_BLOCK_BYTES)
            _exit(1);
        if (wanted >= 0 && m.run == wanted_run && !answer.kind && !m.have.file &&
            m.have.cursor == FILM_VIDEO && m.have.block == (uint64_t)wanted / FILM_BLOCK_BYTES &&
            m.have.valid > wanted % FILM_BLOCK_BYTES) answer = m;
        else give_back = 1;
        break;
    case FILM_NONE:
        if (wanted >= 0 && m.run == wanted_run && !answer.kind && !m.none.file &&
            m.none.cursor == FILM_VIDEO && m.none.block == (uint64_t)wanted / FILM_BLOCK_BYTES)
            answer = m;
        break;
    default: _exit(1);
    }
    pthread_cond_signal(&changed);
    pthread_mutex_unlock(&lock);
    if (give_back) back(m, MSG_DONTWAIT);
}

typedef struct { int64_t pos; uint64_t run; } Reader;

static int read_block(void *ctx, uint8_t *dst, int size) {
    Reader *r = ctx;
    int64_t left = limits.open.size - r->pos;
    if (!left) return AVERROR_EOF;
    pthread_mutex_lock(&lock);
    /* The demuxer may try another read after an interrupted seek. */
    if (r->run && r->run != goal.run) {
        pthread_mutex_unlock(&lock);
        return AVERROR_EXIT;
    }
    wanted = r->pos;
    wanted_run = r->run;
    pthread_mutex_unlock(&lock);
    put((FilmMessage){ .kind = FILM_NEED, .run = r->run, .need.byte = r->pos }, 0);
    pthread_mutex_lock(&lock);
    while (!answer.kind && (!r->run || goal.run == r->run)) pthread_cond_wait(&changed, &lock);
    FilmMessage m = answer;
    answer.kind = 0;
    wanted = -1;
    pthread_mutex_unlock(&lock);
    if (!m.kind) return AVERROR_EXIT;
    if (m.kind == FILM_NONE) return m.none.reason == FILM_PAST_END ? AVERROR_EOF : AVERROR(EIO);
    unsigned from = r->pos % FILM_BLOCK_BYTES;
    int n = FFMIN(left, FFMIN(size, (int)(m.have.valid - from)));
    memcpy(dst, blocks + (size_t)m.have.slot * FILM_BLOCK_BYTES + from, n);
    back(m, 0);
    r->pos += n;
    return n;
}

static int64_t seek_byte(void *ctx, int64_t offset, int whence) {
    Reader *r = ctx;
    int64_t size = limits.open.size;
    if (whence == AVSEEK_SIZE) return size;
    int64_t base = whence == SEEK_SET ? 0 : whence == SEEK_CUR ? r->pos :
                   whence == SEEK_END ? size : -1;
    if (base < 0 || offset < -base || offset > size - base) return AVERROR(EINVAL);
    return r->pos = base + offset;
}

typedef struct {
    Reader reader;
    AVFormatContext *format;
    AVCodecContext *codec;
    AVStream *video;
    AVPacket *packet;
    AVFrame *frame, *best;
    int64_t origin, time;
    int nearest;
} Film;

static int discover(Film *f) {
    f->format = avformat_alloc_context();
    uint8_t *buffer = av_malloc(FILM_BLOCK_BYTES);
    if (!f->format || !buffer) return 0;
    f->format->max_streams = FILM_MAX_TRACKS;
    f->format->pb = avio_alloc_context(buffer, FILM_BLOCK_BYTES, 0, &f->reader,
                                       read_block, NULL, seek_byte);
    if (!f->format->pb || avformat_open_input(&f->format, NULL, NULL, NULL) < 0 ||
        avformat_find_stream_info(f->format, NULL) < 0) return 0;
    const AVCodec *decoder = NULL;
    int index = av_find_best_stream(f->format, AVMEDIA_TYPE_VIDEO, -1, -1, &decoder, 0);
    if (index < 0) return 0;
    f->video = f->format->streams[index];
    AVCodecParameters *p = f->video->codecpar;
    f->codec = avcodec_alloc_context3(decoder);
    if (!f->codec || avcodec_parameters_to_context(f->codec, p) < 0) return 0;
    /* MPEG-4 also checks its padded work buffers. The visible dimensions
     * and exact slot capacity are checked separately before copying out. */
    f->codec->max_pixels = (int64_t)(limits.open.max_width + 128) * (limits.open.max_height + 128);
    f->codec->thread_count = 1;
    f->codec->pkt_timebase = f->video->time_base;
    if (avcodec_open2(f->codec, decoder, NULL) < 0) return 0;
    f->packet = av_packet_alloc();
    f->frame = av_frame_alloc();
    f->best = av_frame_alloc();
    if (!f->packet || !f->frame || !f->best) return 0;
    f->origin = limits.open.start_known ? limits.open.start_us :
        f->format->start_time == AV_NOPTS_VALUE ? 0 : f->format->start_time;
    put((FilmMessage){ .kind = FILM_KIND, .track_info = {
        .stream = index, .type = FILM_VIDEO, .width = p->width, .height = p->height,
        .codec = p->codec_tag, .start_us = f->origin,
        .duration_us = f->format->duration == AV_NOPTS_VALUE ? 0 : f->format->duration } }, 0);
    put((FilmMessage){ .kind = FILM_READY, .ready = {1, 1} }, 0);
    return 1;
}

enum { NOT_FOUND, FOUND, OVERSHOT };
enum { RECOVERY_PACKETS = 300 };

/* When a packet is lost, the last good picture may still cover the goal. */
static int covers(Film *f, int64_t target) {
    if (!f->best->data[0] || f->time > target) return 0;
    if (f->time == target) return 1;
    int64_t duration = av_rescale_q(f->best->duration, f->video->time_base, AV_TIME_BASE_Q);
    return f->time >= 0 && duration > target - f->time;
}

/* Presentation order matters: the preceding packet can be a later picture.
 * Keep the last whole frame at or before the goal and drain delayed frames. */
static int decode_to(Film *f, int64_t target, int before_first) {
    AVStream *v = f->video;
    AVFormatContext *s = f->format;
    unsigned missing = 0;
    int last_packet_key = 0;
    avcodec_flush_buffers(f->codec);
    av_frame_unref(f->best);
    for (;;) {
        pthread_mutex_lock(&lock);
        int cancelled = goal.run != f->reader.run;
        pthread_mutex_unlock(&lock);
        if (cancelled) return NOT_FOUND;
        int rc = avcodec_receive_frame(f->codec, f->frame);
        if (rc == AVERROR_EOF) {
            if (missing && !covers(f, target)) f->nearest = 1;
            return f->best->data[0] ? FOUND : NOT_FOUND;
        }
        if (rc == AVERROR_INVALIDDATA) {
            if (missing >= RECOVERY_PACKETS && last_packet_key) return NOT_FOUND;
            if (!missing) missing = 1;
        }
        if (rc == AVERROR(EAGAIN) || rc == AVERROR_INVALIDDATA) {
            rc = av_read_frame(s, f->packet);
            if (rc == AVERROR_EOF) {
                if (avcodec_send_packet(f->codec, NULL) < 0) return NOT_FOUND;
            } else if (rc < 0) {
                return NOT_FOUND;
            } else {
                if (f->packet->stream_index != v->index) {
                    av_packet_unref(f->packet);
                    continue;
                }
                last_packet_key = !!(f->packet->flags & AV_PKT_FLAG_KEY);
                if (missing && missing < RECOVERY_PACKETS) ++missing;
                rc = avcodec_send_packet(f->codec, f->packet);
                av_packet_unref(f->packet);
                if (rc == AVERROR_INVALIDDATA) {
                    if (missing >= RECOVERY_PACKETS && last_packet_key) return NOT_FOUND;
                    if (!missing) missing = 1;
                } else if (rc < 0) return NOT_FOUND;
            }
            continue;
        }
        if (rc < 0) return NOT_FOUND;
        int key = !!(f->frame->flags & AV_FRAME_FLAG_KEY);
        if (f->frame->decode_error_flags || (f->frame->flags & AV_FRAME_FLAG_CORRUPT)) {
            if (missing >= RECOVERY_PACKETS && key) return NOT_FOUND;
            if (!missing) missing = 1;
            continue;
        }
        /* Until a clean keyframe, a plausible-looking picture may depend
         * on the broken packet. Leave it out of an exact paused seek. */
        if (missing && !key) continue;
        int64_t pts = f->frame->best_effort_timestamp;
        if (pts == AV_NOPTS_VALUE) continue;
        int64_t us = av_rescale_q(pts, v->time_base, AV_TIME_BASE_Q);
        if (__builtin_sub_overflow(us, f->origin, &us)) return NOT_FOUND;
        if (us > target && missing) {
            if (covers(f, target)) return FOUND;
            f->nearest = 1;
            if (f->best->data[0] && f->time >= 0 && target - f->time <= us - target)
                return FOUND;
        } else if (us > target && !before_first) {
            return f->best->data[0] ? FOUND : OVERSHOT;
        }
        missing = 0;
        av_frame_unref(f->best);
        av_frame_move_ref(f->best, f->frame);
        f->time = us;
        if (us >= target) {
            if (us > target) f->nearest = 1;
            return FOUND;
        }
    }
}

static int seek_timestamp(Film *f, int64_t ts) {
    f->format->pb->error = 0;
    f->format->pb->eof_reached = 0;
    return av_seek_frame(f->format, f->video->index, ts, AVSEEK_FLAG_BACKWARD);
}

static int jump(Film *f, int64_t target, int64_t hint) {
    AVFormatContext *s = f->format;
    AVStream *v = f->video;
    int64_t when;
    if (target < 0 || __builtin_add_overflow(target, f->origin, &when)) return 0;
    int past_end = s->duration > 0 && target >= s->duration;
    if (past_end) {
        target = s->duration - 1;
        if (__builtin_add_overflow(target, f->origin, &when)) return 0;
    }
    int64_t ts = av_rescale_q_rnd(when, AV_TIME_BASE_Q, v->time_base, AV_ROUND_DOWN);
    int before_first = v->start_time != AV_NOPTS_VALUE &&
        when < av_rescale_q(v->start_time, v->time_base, AV_TIME_BASE_Q);
    f->nearest = past_end;
    if (before_first) ts = v->start_time;

    /* A transport-stream byte hint names a safe point from the server.
     * With no hint, begin at the start to keep the setup packets. */
    if (!strcmp(s->iformat->name, "mpegts")) {
        s->pb->error = 0;
        s->pb->eof_reached = 0;
        if (hint >= limits.open.size || av_seek_frame(s, -1, hint < 0 ? 0 : hint, AVSEEK_FLAG_BYTE) < 0)
            return 0;
        return decode_to(f, target, before_first) == FOUND;
    }

    /* MP4 indexes keyframes by decode time. With an open GOP a keyframe
     * chosen there can show after the goal. Retry from one keyframe back. */
    int64_t earlier = AV_NOPTS_VALUE;
    if (!before_first && strstr(s->iformat->name, "mp4")) {
        const AVIndexEntry *at = avformat_index_get_entry_from_timestamp(v, ts, AVSEEK_FLAG_BACKWARD);
        if (at && at->timestamp > INT64_MIN + 1) {
            const AVIndexEntry *prev = avformat_index_get_entry_from_timestamp(v, at->timestamp - 1,
                                                                              AVSEEK_FLAG_BACKWARD);
            if (prev) earlier = prev->timestamp;
        }
    }
    if (seek_timestamp(f, ts) < 0) return 0;
    int result = decode_to(f, target, before_first);
    if (result == OVERSHOT && earlier != AV_NOPTS_VALUE && seek_timestamp(f, earlier) >= 0)
        result = decode_to(f, target, 0);
    return result == FOUND;
}

static int picture(Film *f, unsigned slot, uint64_t number) {
    uint8_t *dst = pixels + (size_t)slot * limits.open.picture_bytes;
    AVFrame *p = f->best;
    if (p->format != AV_PIX_FMT_YUV420P || p->width <= 0 || p->height <= 0 ||
        (unsigned)p->width > limits.open.max_width || (unsigned)p->height > limits.open.max_height)
        return 0;
    int bytes = av_image_get_buffer_size(p->format, p->width, p->height, 1);
    if (bytes <= 0 || (unsigned)bytes > limits.open.picture_bytes ||
        av_image_copy_to_buffer(dst, bytes, (const uint8_t *const *)p->data,
                                p->linesize, p->format, p->width, p->height, 1) != bytes) return 0;
    unsigned w = p->width, h = p->height, cw = (w + 1) / 2;
    AVRational sar = av_guess_sample_aspect_ratio(f->format, f->video, p);
    if (sar.num <= 0 || sar.den <= 0) sar = (AVRational){1, 1};
    put((FilmMessage){ .kind = FILM_PICTURE, .run = f->reader.run, .picture = {
        .picture = number, .slot = slot, .at_us = f->time,
        .duration_us = av_rescale_q(p->duration, f->video->time_base, AV_TIME_BASE_Q),
        .width = w, .height = h, .layout = FILM_YUV420P, .bits = 8,
        .offset = {0, w*h, w*h + cw*((h+1)/2)}, .stride = {w, cw, cw},
        .sar_num = sar.num, .sar_den = sar.den, .matrix = p->colorspace,
        .range = p->color_range, .primaries = p->color_primaries, .transfer = p->color_trc,
        .flags = FILM_FINAL | (f->nearest ? FILM_NEAREST : 0) | ((p->flags & AV_FRAME_FLAG_KEY) ? FILM_KEY : 0)
    } }, 0);
    return 1;
}

static unsigned available(void) {
    for (unsigned i = 0; i < limits.open.pictures; ++i)
        if (!outstanding[i]) return i;
    return MAX_SLOTS;
}

static void *decode(void *unused) {
    (void)unused;
    Film f = {0};
    if (!discover(&f)) { trouble(0, FILM_UNSUPPORTED); _exit(1); }
    uint64_t number = 0;
    for (;;) {
        pthread_mutex_lock(&lock);
        while (goal.run == f.reader.run) pthread_cond_wait(&changed, &lock);
        FilmMessage next = goal;
        pthread_mutex_unlock(&lock);
        f.reader.run = next.run;
        int found = jump(&f, next.goal.at_us, next.goal.byte_hint);
        pthread_mutex_lock(&lock);
        unsigned slot = MAX_SLOTS;
        while (found && goal.run == next.run && (!goal.goal.show || (slot = available()) == MAX_SLOTS))
            pthread_cond_wait(&changed, &lock);
        int current = goal.run == next.run;
        if (found && current) outstanding[slot] = ++number;
        pthread_mutex_unlock(&lock);
        if (!current) continue;
        if (!found) {
            trouble(next.run, FILM_CORRUPT);
        } else if (!picture(&f, slot, number)) {
            pthread_mutex_lock(&lock);
            outstanding[slot] = 0;
            pthread_mutex_unlock(&lock);
            trouble(next.run, FILM_UNSUPPORTED);
        } else if (f.format->duration > 0 && next.goal.at_us >= f.format->duration) {
            put((FilmMessage){ .kind = FILM_END, .run = next.run, .end.cursor = FILM_VIDEO }, 0);
        }
    }
}

static uint8_t *pool(int fd, size_t bytes, int access) {
    struct stat st;
    if (fstat(fd, &st) || st.st_size < 0 || (uint64_t)st.st_size < bytes) _exit(1);
    void *p = mmap(NULL, bytes, access, MAP_SHARED, fd, 0);
    if (p == MAP_FAILED) _exit(1);
    return p;
}

int main(void) {
    av_log_set_level(AV_LOG_QUIET);
    limits = take();
    if (limits.kind != FILM_OPEN || limits.run || limits.open.source != FILM_FILE ||
        limits.open.growing || limits.open.seams || limits.open.size <= 0 ||
        !limits.open.blocks || limits.open.blocks > 512 || !limits.open.pictures || limits.open.pictures > MAX_SLOTS ||
        !limits.open.picture_bytes || limits.open.picture_bytes > (1u << 30) ||
        !limits.open.max_width || limits.open.max_width > FILM_MAX_WIDTH ||
        !limits.open.max_height || limits.open.max_height > FILM_MAX_HEIGHT) {
        trouble(0, FILM_UNSUPPORTED);
        return 1;
    }
    blocks = pool(FILM_BLOCKS_FD, (size_t)limits.open.blocks * FILM_BLOCK_BYTES, PROT_READ);
    pixels = pool(FILM_PICTURES_FD, (size_t)limits.open.picture_bytes * limits.open.pictures, PROT_WRITE);
    pthread_t worker;
    if (pthread_create(&worker, NULL, decode, NULL)) return 1;
    for (;;) receive(take());
}
