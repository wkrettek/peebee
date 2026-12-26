/* Video seeks and playback (#349). See film.h for the inherited descriptors.
 * One reader keeps taking goals and returns while the decoder is busy. */
#define _GNU_SOURCE
#include "film.h"
#include "sandbox.h"
#include <pthread.h>
#include <errno.h>
#include <sched.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <unistd.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/imgutils.h>
#ifdef FILM_CHIP
#include "chip/chip.h"
#endif

enum { MAX_SLOTS = 64, MAX_BLOCKS = 512, RETURN_LIMIT = 2 * MAX_BLOCKS };
static FilmMessage limits;
static uint8_t *blocks, *pixels;

/* Never hold the lock across socket I/O. A zero picture number means free. */
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;
static int worker_ready, confined;
static FilmMessage goal, answer, allocation;
static int expecting_room, playing;
static int video_threads = 1;
static uint64_t outstanding[MAX_SLOTS], wanted_run;
static int64_t wanted = -1;

/* At most one pending return per loan. A separate reader keeps draining
 * requests while the decoder waits for space to send a return. */
typedef struct { uint64_t run, loan; } Return;
static Return returns[RETURN_LIMIT];
static unsigned returning, queued;

static void put(FilmMessage m) {
    m.version = FILM_VERSION;
    ssize_t n;
    do n = send(FILM_SOCKET_FD, &m, sizeof m, MSG_NOSIGNAL); while (n < 0 && errno == EINTR);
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

static void back(uint64_t run, uint64_t loan) {
    put((FilmMessage){ .kind = FILM_BACK, .run = run, .back = {loan} });
}

/* The decoder calls this with lock held and gets it back held. The reader
 * must be able to receive even if the app has not read our last message. */
static void send_returns(void) {
    while (queued) {
        Return next = returns[returning];
        returning = (returning + 1) % RETURN_LIMIT;
        --queued;
        pthread_mutex_unlock(&lock);
        back(next.run, next.loan);
        pthread_mutex_lock(&lock);
    }
}

static void wait_for_input(void) {
    if (queued) send_returns();
    else pthread_cond_wait(&changed, &lock);
}

static void trouble(uint64_t run, unsigned code) {
    put((FilmMessage){ .kind = FILM_TROUBLE, .run = run,
        .trouble = {run ? FILM_THIS_RUN : FILM_WHOLE, code} });
}

/* A late HAVE still owes a BACK. Never give an old run's bytes to a new one. */
static void receive(FilmMessage m) {
    pthread_mutex_lock(&lock);
    switch (m.kind) {
    case FILM_ROOM:
        if (m.run || !expecting_room) _exit(1);
        expecting_room = 0;
        allocation = m;
        break;
    case FILM_GOAL:
        if (m.run > goal.run) {
            goal = m;
            playing = 0;
        }
        break;
    case FILM_SHOW:
        if (m.run == goal.run) {
            // A prepared jump needs its own reveal. An already visible
            // goal can start playing without a new seek.
            if (goal.goal.show) playing = 1;
            goal.goal.show = 1;
        }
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
        else {
            if (queued == RETURN_LIMIT) _exit(1);
            returns[(returning + queued) % RETURN_LIMIT] = (Return){ m.run, m.have.loan };
            ++queued;
        }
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
}

typedef struct {
    int64_t pos;
    uint64_t run;
    struct timespec deadline;
    int seeking, expired;
} Reader;

static struct timespec seek_deadline(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    t.tv_nsec += 300000000;
    if (t.tv_nsec >= 1000000000) { ++t.tv_sec; t.tv_nsec -= 1000000000; }
    return t;
}

/* Only a goal that was replaced may lose its reader. On a slow line a seek
 * takes longer than this, and opening again would only take longer still.
 * Called with the lock held. */
static int timed_out(Reader *r) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    if (r->run != goal.run && (t.tv_sec > r->deadline.tv_sec ||
        (t.tv_sec == r->deadline.tv_sec && t.tv_nsec >= r->deadline.tv_nsec)))
        r->expired = 1;
    return r->expired;
}

static int read_block(void *ctx, uint8_t *dst, int size) {
    Reader *r = ctx;
    int64_t left = limits.open.size - r->pos;
    if (!left) return AVERROR_EOF;
    pthread_mutex_lock(&lock);
    send_returns();
    /* Matroska reads its cues in the first seek. MOV can drop its entire
     * index if an interrupted backward read leaves it at byte zero.
     * Keep those reads intact even if another goal arrives. */
    int protect = r->run && (r->seeking || !r->pos);
    if (protect && !r->seeking) r->deadline = seek_deadline();
    if (r->expired || (protect ? timed_out(r) : r->run && r->run != goal.run)) {
        pthread_mutex_unlock(&lock);
        return AVERROR_EXIT;
    }
    wanted = r->pos;
    wanted_run = r->run;
    pthread_mutex_unlock(&lock);
    put((FilmMessage){ .kind = FILM_NEED, .run = r->run, .need.byte = r->pos });
    pthread_mutex_lock(&lock);
    while (!answer.kind && (protect || !r->run || goal.run == r->run)) {
        if (protect && timed_out(r)) break;
        if (protect && !queued && r->run != goal.run)
            pthread_cond_clockwait(&changed, &lock, CLOCK_MONOTONIC, &r->deadline);
        else wait_for_input();
    }
    FilmMessage m = answer;
    answer.kind = 0;
    wanted = -1;
    pthread_mutex_unlock(&lock);
    if (!m.kind) return AVERROR_EXIT;
    if (m.kind == FILM_NONE) return m.none.reason == FILM_PAST_END ? AVERROR_EOF : AVERROR(EIO);
    unsigned from = r->pos % FILM_BLOCK_BYTES;
    int n = FFMIN(left, FFMIN(size, (int)(m.have.valid - from)));
    memcpy(dst, blocks + (size_t)m.have.slot * FILM_BLOCK_BYTES + from, n);
    back(m.run, m.have.loan);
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
    int64_t origin, time, ahead;
    int draining;
    int retry_serial;
    unsigned flags;
} Film;

// FFmpeg also represents full-range 8-bit 4:2:0 as a separate format.
static unsigned range(int format, enum AVColorRange color_range) {
    return format == AV_PIX_FMT_YUVJ420P ? AVCOL_RANGE_JPEG : color_range;
}

static int open_decoder(Film *f, const AVCodec *decoder, int threads) {
    AVCodecParameters *p = f->video->codecpar;
    f->codec = avcodec_alloc_context3(decoder);
    if (!f->codec || avcodec_parameters_to_context(f->codec, p) < 0) return 0;
    /* MPEG-4 also checks its padded work buffers. The visible dimensions
     * and exact slot capacity are checked separately before copying out. */
    f->codec->max_pixels = (int64_t)(limits.open.max_width + 128) * (limits.open.max_height + 128);
    f->codec->thread_count = threads;
#ifdef FILM_CHIP
    if (chip) f->codec->thread_count = 1;
#endif
    // H.264 can otherwise conceal broken references and return an
    // unmarked duplicate. Let decode_to recover at a clean keyframe.
    if (p->codec_id == AV_CODEC_ID_H264) f->codec->err_recognition |= AV_EF_EXPLODE;
    f->codec->pkt_timebase = f->video->time_base;
#ifdef FILM_CHIP
    if (!chip_use(f->codec)) return 0;
#endif
    return avcodec_open2(f->codec, decoder, NULL) >= 0;
}

static int discover(Film *f, int announce, int threads) {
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
#ifdef FILM_CHIP
    decoder = chip_decoder(decoder);
#endif
    if (!open_decoder(f, decoder, threads)) return 0;
    f->packet = av_packet_alloc();
    f->frame = av_frame_alloc();
    f->best = av_frame_alloc();
    if (!f->packet || !f->frame || !f->best) return 0;
    f->origin = limits.open.start_known ? limits.open.start_us :
        f->format->start_time == AV_NOPTS_VALUE ? 0 : f->format->start_time;
    for (unsigned i = 0; i < f->format->nb_streams; ++i)
        if (f->format->streams[i] != f->video) f->format->streams[i]->discard = AVDISCARD_ALL;
    if (!announce) return 1;
    pthread_mutex_lock(&lock);
    expecting_room = !limits.open.pictures;
    pthread_mutex_unlock(&lock);
    put((FilmMessage){ .kind = FILM_KIND, .track_info = {
        .stream = index, .type = FILM_VIDEO, .width = p->width, .height = p->height,
        .codec = p->codec_tag, .start_us = f->origin, .range = range(p->format, p->color_range),
        .duration_us = f->format->duration == AV_NOPTS_VALUE ? 0 : f->format->duration } });
    put((FilmMessage){ .kind = FILM_READY, .ready = {1, 1} });
    return 1;
}

enum { NOT_FOUND, FOUND, OVERSHOT, DRAINED, RECOVERED, BROKEN_TAIL };
enum { RECOVERY_PACKETS = 300 };

/* When a packet is lost, the last good picture may still cover the goal. */
static int covers(Film *f, int64_t target) {
    if (!f->best->buf[0] || f->time > target) return 0;
    if (f->time == target) return 1;
    int64_t duration = av_rescale_q(f->best->duration, f->video->time_base, AV_TIME_BASE_Q);
    return f->time >= 0 && duration > target - f->time;
}

/* Return one whole picture in display order, including delayed pictures
 * after the last packet. Keep it in frame until the caller takes it. */
static int next_frame(Film *f, int seeking) {
    AVStream *v = f->video;
    AVFormatContext *s = f->format;
    unsigned missing = 0;
    int last_packet_key = 0;
    int can_retry = seeking && f->codec->codec_id == AV_CODEC_ID_H264 &&
                    (f->codec->active_thread_type & FF_THREAD_FRAME);
    for (;;) {
        pthread_mutex_lock(&lock);
        send_returns();
        int cancelled = goal.run != f->reader.run;
        pthread_mutex_unlock(&lock);
        if (cancelled) return NOT_FOUND;
        int rc = avcodec_receive_frame(f->codec, f->frame);
        if (rc == AVERROR_EOF) return missing ? BROKEN_TAIL : DRAINED;
        if (rc == AVERROR_INVALIDDATA) {
            if (can_retry) { f->retry_serial = 1; return NOT_FOUND; }
            if (missing >= RECOVERY_PACKETS && last_packet_key) return NOT_FOUND;
            if (!missing) missing = 1;
            // A frame worker can report a bad frame while draining, with
            // other pictures still queued. Read those without sending EOF again.
            continue;
        }
        if (rc == AVERROR(EAGAIN)) {
            if (f->draining) return NOT_FOUND;
            rc = av_read_frame(s, f->packet);
            if (rc == AVERROR_EOF) {
                if (avcodec_send_packet(f->codec, NULL) < 0) return NOT_FOUND;
                f->draining = 1;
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
                    if (can_retry) { f->retry_serial = 1; return NOT_FOUND; }
                    if (missing >= RECOVERY_PACKETS && last_packet_key) return NOT_FOUND;
                    if (!missing) missing = 1;
                } else if (rc < 0) return NOT_FOUND;
            }
            continue;
        }
        if (rc < 0) return NOT_FOUND;
        int key = !!(f->frame->flags & AV_FRAME_FLAG_KEY);
        if (f->frame->decode_error_flags || (f->frame->flags & AV_FRAME_FLAG_CORRUPT)) {
            if (can_retry) { f->retry_serial = 1; return NOT_FOUND; }
            if (missing >= RECOVERY_PACKETS && key) return NOT_FOUND;
            if (!missing) missing = 1;
            continue;
        }
        /* Until a clean keyframe, a plausible-looking picture may depend
         * on the broken packet. Wait for a clean one before resuming. */
        if (missing && !key) continue;
        int64_t pts = f->frame->best_effort_timestamp;
        if (pts == AV_NOPTS_VALUE) continue;
        int64_t us = av_rescale_q(pts, v->time_base, AV_TIME_BASE_Q);
        if (__builtin_sub_overflow(us, f->origin, &us)) return NOT_FOUND;
        f->ahead = us;
        return missing ? RECOVERED : FOUND;
    }
}

/* Keep the last whole frame at or before the goal. If deciding which
 * one required reading another, that is the first picture of playback. */
static int decode_to(Film *f, int64_t target, int before_first) {
    f->draining = 0;
    avcodec_flush_buffers(f->codec);
    if (f->codec->codec_id == AV_CODEC_ID_HEVC) {
        // FFmpeg 8.1.4 can leave pictures in HEVC's output queue after
        // flushing, especially when the last seek drained near EOF.
        // Discard those before feeding the first packet of the new seek.
        while (avcodec_receive_frame(f->codec, f->frame) == 0)
            av_frame_unref(f->frame);
    }
    av_frame_unref(f->best);
    for (;;) {
        int result = next_frame(f, 1);
        if (result == NOT_FOUND) return NOT_FOUND;
        if (result == BROKEN_TAIL) {
            if (!f->best->buf[0]) return OVERSHOT;
            if (!covers(f, target)) f->flags |= FILM_NEAREST;
        }
        if (result == DRAINED || result == BROKEN_TAIL)
            return f->best->buf[0] ? FOUND : NOT_FOUND;
        int missing = result == RECOVERED;
        int64_t us = f->ahead;
        if (us > target && missing) {
            if (covers(f, target)) return FOUND;
            f->flags |= FILM_NEAREST;
            if (f->best->buf[0] && f->time >= 0 && target - f->time <= us - target)
                return FOUND;
        } else if (us > target && !before_first) {
            return f->best->buf[0] ? FOUND : OVERSHOT;
        }
        av_frame_unref(f->best);
        av_frame_move_ref(f->best, f->frame);
        f->time = us;
        if (us >= target) {
            if (us > target) f->flags |= FILM_NEAREST;
            return FOUND;
        }
    }
}

static int seek_to(Film *f, int64_t ts, int flags) {
    f->format->pb->error = 0;
    f->format->pb->eof_reached = 0;
    f->reader.deadline = seek_deadline();
    f->reader.seeking = 1;
    int rc = av_seek_frame(f->format, flags == AVSEEK_FLAG_BYTE ? -1 : f->video->index, ts, flags);
    f->reader.seeking = 0;
    pthread_mutex_lock(&lock);
    int late = timed_out(&f->reader);
    pthread_mutex_unlock(&lock);
    return late ? AVERROR_EXIT : rc;
}

static int replaced(Film *f) {
    pthread_mutex_lock(&lock);
    int is = goal.run != f->reader.run;
    pthread_mutex_unlock(&lock);
    return is;
}

/* A transport stream has no index. FFmpeg finds a packet by its time,
 * here and there in the file, but not a keyframe. So begin a little
 * earlier and read on without decoding, for the last keyframe that shows
 * at `ts` or before it. If there is none, go further back. Gives where it
 * begins and sets its time, or the start of the file. A new goal cancels
 * this, which spoils nothing. */
static int64_t find_key(Film *f, int64_t ts, int64_t *time) {
    AVFormatContext *s = f->format;
    AVStream *v = f->video;
    int64_t back = av_rescale_q(2, (AVRational){1, 1}, v->time_base), until = ts, key = -1;
    for (int first = 0; key < 0 && !first && !replaced(f); back *= 3) {
        int64_t from = ts - back;
        int past = 0;
        first = v->start_time == AV_NOPTS_VALUE || from <= v->start_time;
        s->pb->error = s->pb->eof_reached = 0;
        if (av_seek_frame(s, first ? -1 : v->index, first ? 0 : from,
                          first ? AVSEEK_FLAG_BYTE : AVSEEK_FLAG_BACKWARD) < 0) break;
        while (!past && av_read_frame(s, f->packet) >= 0) {
            AVPacket *p = f->packet;
            if (p->stream_index == v->index) {
                past = p->dts != AV_NOPTS_VALUE && p->dts > until;
                if (!past && (p->flags & AV_PKT_FLAG_KEY) && p->pts != AV_NOPTS_VALUE && p->pts <= ts && p->pos >= 0) {
                    key = p->pos;
                    *time = p->pts;
                }
            }
            av_packet_unref(p);
        }
        until = from;
    }
    return FFMAX(key, 0);
}

static int jump(Film *f, int64_t target, int64_t hint) {
    AVFormatContext *s = f->format;
    AVStream *v = f->video;
    int64_t when;
    if (target < 0 || __builtin_add_overflow(target, f->origin, &when)) return 0;
    // A Matroska duration can equal the last frame's timestamp. Seek
    // inside the file, but decode up to the original goal, including it.
    if (s->duration > 0 && target >= s->duration &&
        __builtin_add_overflow(s->duration - 1, f->origin, &when)) return 0;
    int64_t ts = av_rescale_q_rnd(when, AV_TIME_BASE_Q, v->time_base, AV_ROUND_DOWN);
    int before_first = v->start_time != AV_NOPTS_VALUE &&
        when < av_rescale_q(v->start_time, v->time_base, AV_TIME_BASE_Q);
    f->flags = FILM_FINAL;
    if (before_first) ts = v->start_time;

    /* A byte hint names a safe point from the server. */
    if (!strcmp(s->iformat->name, "mpegts")) {
        int64_t shows = INT64_MIN, at = hint >= 0 ? hint : before_first ? 0 : find_key(f, ts, &shows);
        if (at >= limits.open.size || seek_to(f, at, AVSEEK_FLAG_BYTE) < 0) return 0;
        int result = decode_to(f, target, before_first);
        // As below: what looks like damage may only be an open GOP.
        if ((result == OVERSHOT || (result == FOUND && (f->flags & FILM_NEAREST) && f->time > target)) && at && hint < 0) {
            at = shows == INT64_MIN ? 0 : find_key(f, shows - 1, &shows);
            f->flags = FILM_FINAL;
            if (seek_to(f, at, AVSEEK_FLAG_BYTE) < 0) return 0;
            result = decode_to(f, target, 0);
        }
        return result == FOUND;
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
    if (seek_to(f, ts, AVSEEK_FLAG_BACKWARD) < 0) return 0;
    int result = decode_to(f, target, before_first);
    // Missing references on the leading B frames of an open GOP can
    // look like damage. Try the earlier key before settling for NEAREST.
    if ((result == OVERSHOT || (result == FOUND && (f->flags & FILM_NEAREST))) &&
        earlier != AV_NOPTS_VALUE && seek_to(f, earlier, AVSEEK_FLAG_BACKWARD) >= 0) {
        f->flags = FILM_FINAL;
        result = decode_to(f, target, 0);
    }
    return result == FOUND;
}

/* Tells the app about the picture in `slot`. */
static void announce(Film *f, unsigned slot, uint64_t number, int layout, int bits,
                     const unsigned *offset, const unsigned *stride) {
    AVFrame *p = f->best;
    AVRational sar = av_guess_sample_aspect_ratio(f->format, f->video, p);
    if (sar.num <= 0 || sar.den <= 0) sar = (AVRational){1, 1};
    put((FilmMessage){ .kind = FILM_PICTURE, .run = f->reader.run, .picture = {
        .picture = number, .slot = slot, .at_us = f->time,
        .duration_us = av_rescale_q(p->duration, f->video->time_base, AV_TIME_BASE_Q),
        .width = p->width, .height = p->height, .layout = layout, .bits = bits,
        .offset = {offset[0], offset[1], offset[2]}, .stride = {stride[0], stride[1], stride[2]},
        .sar_num = sar.num, .sar_den = sar.den, .matrix = p->colorspace,
        .range = range(p->format, p->color_range), .primaries = p->color_primaries, .transfer = p->color_trc,
        .flags = f->flags | ((p->flags & AV_FRAME_FLAG_KEY) ? FILM_KEY : 0)
    } });
}

static int picture(Film *f, unsigned slot, uint64_t number) {
    uint8_t *dst = pixels + (size_t)slot * limits.open.picture_bytes;
    AVFrame *p = f->best;
#ifdef FILM_CHIP
    if (p->format == AV_PIX_FMT_VAAPI) {
        unsigned stride, colours;
        int bits;
        if (p->width <= 0 || p->height <= 0 || (unsigned)p->width > limits.open.max_width || (unsigned)p->height > limits.open.max_height ||
            !chip_fetch(p, dst, limits.open.picture_bytes, &stride, &colours, &bits)) return 0;
        announce(f, slot, number, bits == 10 ? FILM_P010 : FILM_NV12, bits, (unsigned[3]){0, colours}, (unsigned[3]){stride, stride});
        return 1;
    }
#endif
    unsigned sample = p->format == AV_PIX_FMT_YUV420P10LE ? 2 : 1;
    if ((sample == 1 && p->format != AV_PIX_FMT_YUV420P && p->format != AV_PIX_FMT_YUVJ420P) ||
        p->width <= 0 || p->height <= 0 ||
        (unsigned)p->width > limits.open.max_width || (unsigned)p->height > limits.open.max_height)
        return 0;
    int bytes = av_image_get_buffer_size(p->format, p->width, p->height, 1);
    if (bytes <= 0 || (unsigned)bytes > limits.open.picture_bytes ||
        av_image_copy_to_buffer(dst, bytes, (const uint8_t *const *)p->data,
                                p->linesize, p->format, p->width, p->height, 1) != bytes) return 0;
    unsigned w = p->width, h = p->height, cw = (w + 1) / 2;
    unsigned y = w * sample, uv = cw * sample;
    announce(f, slot, number, FILM_YUV420P, sample == 2 ? 10 : 8,
             (unsigned[3]){0, y*h, y*h + uv*((h+1)/2)}, (unsigned[3]){y, uv, uv});
    return 1;
}

static unsigned available(void) {
    for (unsigned i = 0; i < limits.open.pictures; ++i)
        if (!outstanding[i]) return i;
    return MAX_SLOTS;
}

/* Closing with unread input can hide TROUBLE behind a socket reset.
 * Keep taking messages and returning loans until the app ends the film. */
static _Noreturn void stop_film(unsigned code) {
    trouble(0, code);
    pthread_mutex_lock(&lock);
    for (;;) wait_for_input();
}

static void reopen(Film *f) {
    AVIOContext *io = f->format->pb;
    int threads = f->codec->thread_count;
#ifdef FILM_CHIP
    if (chip_broken) threads = video_threads;
    chip_broken = 0;
#endif
    av_packet_free(&f->packet);
    av_frame_free(&f->frame);
    av_frame_free(&f->best);
    avcodec_free_context(&f->codec);
    avformat_close_input(&f->format);
    av_freep(&io->buffer);
    avio_context_free(&io);
    *f = (Film){0};
    if (!discover(f, 0, threads)) stop_film(FILM_UNSUPPORTED);
}

static int seek_picture(Film *f, FilmMessage next) {
    if (jump(f, next.goal.at_us, next.goal.byte_hint)) return 1;
    if (!f->retry_serial) return 0;
    // Strict H.264 frame workers can keep rejecting references after
    // entering an open GOP. Use one worker for this film, with the same
    // strict checks. Retain the demuxer and its index.
    f->retry_serial = 0;
    const AVCodec *decoder = f->codec->codec;
    av_frame_unref(f->frame);
    av_frame_unref(f->best);
    avcodec_free_context(&f->codec);
    if (!open_decoder(f, decoder, 1)) stop_film(FILM_UNSUPPORTED);
    pthread_mutex_lock(&lock);
    int current = goal.run == next.run;
    pthread_mutex_unlock(&lock);
    return current && jump(f, next.goal.at_us, next.goal.byte_hint);
}

static int fits(unsigned count, unsigned bytes) {
    return count && count <= MAX_SLOTS && bytes && bytes <= FILM_POOL_BYTES / count;
}

#ifdef FILM_CHIP
/* The chip failed while the film played. The processor goes on with the picture after the one at `shown`. */
static int go_on(Film *f, uint64_t run, int64_t shown) {
    reopen(f);
    f->reader.run = run;
    int found = seek_picture(f, (FilmMessage){ .run = run, .goal = { .at_us = shown, .byte_hint = -1 } });
    f->flags = FILM_FOLLOWING;
    return found;
}
#endif

/* Gives 0 when the chip failed at the first picture, and the jump has to be done over.
 * A paused app returns even pictures it does not draw. Wait for SHOW
 * before decoding more or it could read the whole film at rest. Only
 * this thread takes slots, so a free one stays free during decoding. */
static int deliver(Film *f, uint64_t *number, int past_end) {
    uint64_t run = f->reader.run;
#ifdef FILM_CHIP
    int64_t shown = f->time;
#endif
    if (past_end) f->flags |= FILM_NEAREST;
    for (;;) {
        pthread_mutex_lock(&lock);
        unsigned slot = MAX_SLOTS;
        while (goal.run == run && (!goal.goal.show || (f->flags == FILM_FOLLOWING && !playing) ||
                                   (slot = available()) == MAX_SLOTS))
            wait_for_input();
        pthread_mutex_unlock(&lock);
        if (slot == MAX_SLOTS) return 1;

        int following = f->flags == FILM_FOLLOWING;
        int result = following && !f->frame->buf[0] ? next_frame(f, 0) : FOUND;
        pthread_mutex_lock(&lock);
        int current = goal.run == run;
        if (current && (result == FOUND || result == RECOVERED))
            outstanding[slot] = ++*number;
        pthread_mutex_unlock(&lock);
        if (!current) return 1;
        if (result == DRAINED || result == BROKEN_TAIL) break;
#ifdef FILM_CHIP
        if (chip_broken) {
            if (go_on(f, run, shown)) continue;
            pthread_mutex_lock(&lock);
            current = goal.run == run;
            pthread_mutex_unlock(&lock);
            if (!current) return 1;
        }
#endif
        if (result == NOT_FOUND) stop_film(FILM_CORRUPT);
        if (following) {
            av_frame_unref(f->best);
            av_frame_move_ref(f->best, f->frame);
            f->time = f->ahead;
        }
        if (!picture(f, slot, *number)) {
            pthread_mutex_lock(&lock);
            outstanding[slot] = 0;
            pthread_mutex_unlock(&lock);
#ifdef FILM_CHIP
            if (chip_broken) {
                if (!following) return 0;
                if (go_on(f, run, shown)) continue;
                pthread_mutex_lock(&lock);
                current = goal.run == run;
                pthread_mutex_unlock(&lock);
                if (!current) return 1;
            }
#endif
            if (following) stop_film(FILM_UNSUPPORTED);
            trouble(run, FILM_UNSUPPORTED);
            return 1;
        }
#ifdef FILM_CHIP
        shown = f->time;
#endif
        if (past_end) break;
        f->flags = FILM_FOLLOWING;
    }
    put((FilmMessage){ .kind = FILM_END, .run = run, .end.cursor = FILM_VIDEO });
    return 1;
}

static void *decode(void *unused) {
    (void)unused;
    // Finish pthread startup before the socket reader restricts both threads.
    pthread_mutex_lock(&lock);
    worker_ready = 1;
    pthread_cond_signal(&changed);
    while (!confined) pthread_cond_wait(&changed, &lock);
    pthread_mutex_unlock(&lock);
    Film f = {0};
    if (!discover(&f, 1, video_threads)) stop_film(FILM_UNSUPPORTED);
    // KIND tells the app how much space each picture needs. A goal can
    // arrive first, but no slot is touched until the cut is known.
    pthread_mutex_lock(&lock);
    if (!limits.open.pictures) {
        while (!allocation.kind) wait_for_input();
        if (!fits(allocation.room.pictures, allocation.room.picture_bytes)) {
            pthread_mutex_unlock(&lock);
            stop_film(FILM_UNSUPPORTED);
        }
        limits.open.pictures = allocation.room.pictures;
        limits.open.picture_bytes = allocation.room.picture_bytes;
    }
    pthread_mutex_unlock(&lock);
    uint64_t number = 0;
    for (;;) {
        pthread_mutex_lock(&lock);
        while (goal.run == f.reader.run) wait_for_input();
        FilmMessage next = goal;
        pthread_mutex_unlock(&lock);
        f.reader.run = next.run;
        int found;
#ifdef FILM_CHIP
again:
#endif
        found = seek_picture(&f, next);
#ifdef FILM_CHIP
        if (chip_broken) {
broken:
            /* The processor takes over, with the same goal. */
            reopen(&f);
            f.reader.run = next.run;
            goto again;
        }
#endif
        if (f.reader.expired) {
            // The partial index is unusable. Reopen without a second READY
            // and retry at most once, only if this goal is still wanted.
            reopen(&f);
            pthread_mutex_lock(&lock);
            int retry = goal.run == next.run;
            pthread_mutex_unlock(&lock);
            if (!retry) continue;
            f.reader.run = next.run;
            found = seek_picture(&f, next);
            if (f.reader.expired) {
                reopen(&f);
                f.reader.run = next.run;
                found = 0;
            }
        }
        if (found) {
            int past_end = f.format->duration > 0 && next.goal.at_us >= f.format->duration &&
                f.time < next.goal.at_us;
            int done = deliver(&f, &number, past_end);
#ifdef FILM_CHIP
            if (!done) goto broken;
#else
            (void)done;
#endif
        } else {
            pthread_mutex_lock(&lock);
            int current = goal.run == next.run;
            pthread_mutex_unlock(&lock);
            if (current) trouble(next.run, FILM_CORRUPT);
        }
    }
    return NULL;
}

static uint8_t *pool(int fd, size_t bytes, int access) {
    struct stat st;
    if (fstat(fd, &st) || st.st_size < 0 || (uint64_t)st.st_size < bytes) _exit(1);
    void *p = mmap(NULL, bytes, access, MAP_SHARED, fd, 0);
    if (p == MAP_FAILED) _exit(1);
    return p;
}

/* Only advertise video that this helper can deliver. AAC is linked for
 * stream discovery, but the sound ring is not fed yet. The decoder names
 * let the app check which implementation the build actually contains. */
static int kinds(void) {
    static const enum AVCodecID ids[] = {
        AV_CODEC_ID_H264, AV_CODEC_ID_HEVC, AV_CODEC_ID_AV1,
        AV_CODEC_ID_MPEG4, AV_CODEC_ID_MPEG2VIDEO, AV_CODEC_ID_AAC
    };
    fputs("{\"video\":[", stdout);
    for (int names = 0; names < 2; ++names) {
        if (names) fputs("],\"audio\":[],\"decoders\":[", stdout);
        const char *sep = "";
        for (unsigned i = 0; i < sizeof ids / sizeof ids[0]; ++i) {
            const AVCodec *codec = avcodec_find_decoder(ids[i]);
            if (!codec || (!names && codec->type != AVMEDIA_TYPE_VIDEO)) continue;
            printf("%s\"%s\"", sep, names ? codec->name : avcodec_get_name(ids[i]));
            sep = ",";
        }
    }
    return puts("],\"pixel_formats\":[\"yuv420p\",\"yuv420p10le\"]}") < 0;
}

int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "--kinds")) return kinds();
    if (argc != 1) return 1;
    cpu_set_t cpus;
    if (sched_getaffinity(0, sizeof cpus, &cpus) == 0)
        video_threads = FFMAX(1, FFMIN(4, CPU_COUNT(&cpus)));
    struct timeval timeout = { .tv_sec = 2 };
    if (setsockopt(FILM_SOCKET_FD, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout)) return 1;
    av_log_set_level(AV_LOG_QUIET);
    limits = take();
    if (limits.kind != FILM_OPEN || limits.run || limits.open.source != FILM_FILE ||
        limits.open.growing || limits.open.seams || limits.open.size <= 0 ||
        !limits.open.blocks || limits.open.blocks > MAX_BLOCKS ||
        ((limits.open.pictures || limits.open.picture_bytes) &&
         !fits(limits.open.pictures, limits.open.picture_bytes)) ||
        !limits.open.max_width || limits.open.max_width > FILM_MAX_WIDTH ||
        !limits.open.max_height || limits.open.max_height > FILM_MAX_HEIGHT) {
        trouble(0, FILM_UNSUPPORTED);
        for (;;) {
            FilmMessage m = take();
            if (m.kind == FILM_HAVE) back(m.run, m.have.loan);
        }
    }
    blocks = pool(FILM_BLOCKS_FD, (size_t)limits.open.blocks * FILM_BLOCK_BYTES, PROT_READ);
    size_t capacity = limits.open.pictures ?
        (size_t)limits.open.picture_bytes * limits.open.pictures : FILM_POOL_BYTES;
    pixels = pool(FILM_PICTURES_FD, capacity, PROT_WRITE);
    close(FILM_BLOCKS_FD);
    close(FILM_PICTURES_FD);
    close(FILM_SOUND_FD);
#ifdef FILM_CHIP
    chip_find();
#endif
    pthread_t worker;
    pthread_mutex_lock(&lock);
    if (pthread_create(&worker, NULL, decode, NULL)) _exit(1);
    while (!worker_ready) pthread_cond_wait(&changed, &lock);
#ifdef FILM_CHIP
    if (chip ? confine_chip() : confine_film()) _exit(1);
#else
    if (confine_film()) _exit(1);
#endif
    confined = 1;
    pthread_cond_signal(&changed);
    pthread_mutex_unlock(&lock);
    for (;;) receive(take());
}
