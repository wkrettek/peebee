/* Video seeks and playback (#349). See film.h for the inherited descriptors.
 * One reader keeps taking goals and returns while the decoder is busy. */
#define _GNU_SOURCE
#include "film.h"
#include "sandbox.h"
#include <pthread.h>
#include <errno.h>
#include <math.h>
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
#include <libavutil/display.h>
#include <libavutil/imgutils.h>
#include <libavutil/intreadwrite.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
#ifdef __linux__
#include "chip/chip.h"
int peebee_check_chip(int argc, char **argv);
#endif

enum { MAX_SLOTS = 64, MAX_BLOCKS = 4096, RETURN_LIMIT = 2 * MAX_BLOCKS };
static FilmMessage limits;
static uint8_t *blocks, *pixels;

/* Never hold the lock across socket I/O. A zero picture number means free. */
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t changed = PTHREAD_COND_INITIALIZER;
static int workers_ready, confined;
static FilmMessage goal, allocation;
static int expecting_room, playing, preview_allowed;
static int video_threads = 1;
static uint64_t outstanding[MAX_SLOTS];

/* Pictures and sound each have a reader, with one read at a time. `ahead`
 * holds its lent blocks from `first` on, each at its number modulo the size.
 * The one at `first` is being read, and stays until the reader leaves it. */
static FilmMessage ahead[2][FILM_LENT], none[2];
static uint64_t first[2], first_run[2];

/* What should be heard. The place counts once the picture has settled on
 * it, so that sound never competes with a jump. */
typedef struct { uint64_t run, voice; int64_t at, hint; int32_t track; } Tune;
static Tune tune;
static uint64_t settled, released;
/* How far the sound of a run was made, whether that was all of it, and
 * whether it waits for the app to take some. */
static struct { uint64_t run; int64_t to; int over, waits; } sung;
static unsigned sounds;
static int64_t origin, picture_byte;
/* Only the video decoder spends picture numbers, also across reopens. */
static uint64_t picture_number, preview_run;

/* At most one pending return per loan. A separate reader keeps draining
 * requests while the decoder waits for space to send a return. */
typedef struct { uint64_t run, loan; } Return;
static Return returns[RETURN_LIMIT];
static unsigned returning, queued;

static pthread_mutex_t send_lock = PTHREAD_MUTEX_INITIALIZER;

static int send_record(FilmMessage m, int optional) {
    m.version = FILM_VERSION;
    int flags = MSG_NOSIGNAL | (optional ? MSG_DONTWAIT : 0);
    pthread_mutex_lock(&send_lock);
#ifdef __APPLE__
    const uint8_t *buf = (const uint8_t *)&m;
    size_t off = 0;
    while (off < sizeof m) {
        ssize_t n;
        int f = off == 0 ? flags : MSG_NOSIGNAL;
        do n = send(FILM_SOCKET_FD, buf + off, sizeof m - off, f); while (n < 0 && errno == EINTR);
        if (off == 0 && optional && n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            pthread_mutex_unlock(&send_lock);
            return 0;
        }
        if (n <= 0) {
            int err = errno;
            pthread_mutex_unlock(&send_lock);
            _exit(err == EPIPE || err == ECONNRESET ? 0 : 1);
        }
        off += (size_t)n;
    }
    pthread_mutex_unlock(&send_lock);
    return 1;
#else
    ssize_t n;
    do n = send(FILM_SOCKET_FD, &m, sizeof m, flags); while (n < 0 && errno == EINTR);
    int err = errno;
    pthread_mutex_unlock(&send_lock);
    if (optional && n < 0 && (err == EAGAIN || err == EWOULDBLOCK)) return 0;
    // The app may close the film at any moment.
    if (n != sizeof m) _exit(err == EPIPE || err == ECONNRESET ? 0 : 1);
    return 1;
#endif
}

static void put(FilmMessage m) {
    send_record(m, 0);
}

static FilmMessage take(void) {
    FilmMessage m;
    ssize_t n;
#ifdef __APPLE__
    const int flags = MSG_WAITALL;
#else
    const int flags = MSG_TRUNC;
#endif
    do n = recv(FILM_SOCKET_FD, &m, sizeof m, flags); while (n < 0 && errno == EINTR);
    if (!n || (n < 0 && errno == ECONNRESET)) _exit(0);
    if (n != sizeof m || m.version != FILM_VERSION) _exit(1);
    return m;
}

static void back(uint64_t run, uint64_t loan, unsigned unread) {
    put((FilmMessage){ .kind = FILM_BACK, .run = run, .back = {loan, unread} });
}

/* The decoder calls this with lock held and gets it back held. The reader
 * must be able to receive even if the app has not read our last message. */
static void send_returns(void) {
    while (queued) {
        Return next = returns[returning];
        returning = (returning + 1) % RETURN_LIMIT;
        --queued;
        pthread_mutex_unlock(&lock);
        back(next.run, next.loan, 1);
        pthread_mutex_lock(&lock);
    }
}

/* Only the pictures' thread sends returns, so they keep their order. */
static void wait_for_input(void) {
    if (queued) send_returns();
    else pthread_cond_wait(&changed, &lock);
}

static void trouble(uint64_t run, unsigned code) {
    put((FilmMessage){ .kind = FILM_TROUBLE, .run = run,
        .trouble = {run ? FILM_THIS_RUN : FILM_WHOLE, code} });
}

/* Whether the reader is at this block, or gets to it soon. */
static int within(unsigned cursor, uint64_t run, uint64_t block) {
    return run == first_run[cursor] && block >= first[cursor] &&
        block - first[cursor] < FFMAX(1, FFMIN(FILM_LENT, limits.open.blocks / 8));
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
            tune = (Tune){ m.run, m.goal.voice, 0, m.goal.byte_hint, m.goal.track };
            // A prepared goal is never previewed, even if SHOW arrives
            // before the decoder wakes up to process the goal.
            preview_allowed = m.goal.show && m.goal.mode <= FILM_GLANCE;
        }
        break;
    case FILM_TRACK:
        if (m.run == goal.run && m.track.voice > tune.voice)
            tune = (Tune){ m.run, m.track.voice, m.track.at_us, -1, m.track.track };
        break;
    case FILM_HEARD:
        if (m.heard.place > released) released = m.heard.place;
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
        if (m.have.cursor <= FILM_AUDIO && !m.have.file && within(m.have.cursor, m.run, m.have.block) &&
            !ahead[m.have.cursor][m.have.block % FILM_LENT].kind)
            ahead[m.have.cursor][m.have.block % FILM_LENT] = m;
        else {
            if (queued == RETURN_LIMIT) _exit(1);
            returns[(returning + queued) % RETURN_LIMIT] = (Return){ m.run, m.have.loan };
            ++queued;
        }
        break;
    case FILM_NONE:
        if (m.none.cursor <= FILM_AUDIO && !m.none.file &&
            m.run == first_run[m.none.cursor] && m.none.block == first[m.none.cursor]) none[m.none.cursor] = m;
        break;
    default: _exit(1);
    }
    // Two decoders may be waiting for different things.
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
}

typedef struct {
    int64_t pos;
    // voice is 0 for pictures.
    uint64_t run, voice;
    unsigned cursor;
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

/* Another place, or another sound track. Called with lock held. */
static int stale(const Reader *r) {
    return r->run != goal.run || (r->voice && r->voice != tune.voice);
}

/* Only a goal that was replaced may lose its reader. On a slow line a seek
 * takes longer than this, and opening again would only take longer still.
 * Called with the lock held. */
static int timed_out(Reader *r) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    if (stale(r) && (t.tv_sec > r->deadline.tv_sec ||
        (t.tv_sec == r->deadline.tv_sec && t.tv_nsec >= r->deadline.tv_nsec)))
        r->expired = 1;
    return r->expired;
}

static int read_block(void *ctx, uint8_t *dst, int size) {
    Reader *r = ctx;
    int64_t left = limits.open.size - r->pos;
    if (!left) return AVERROR_EOF;
    pthread_mutex_lock(&lock);
    if (r->cursor == FILM_VIDEO) send_returns();
    /* Matroska reads its cues in the first seek. MOV can drop its entire
     * index if an interrupted backward read leaves it at byte zero.
     * Keep those reads intact even if another goal arrives. */
    int protect = r->run && (r->seeking || !r->pos);
    if (protect && !r->seeking) r->deadline = seek_deadline();
    if (r->expired || (protect ? timed_out(r) : r->run && stale(r))) {
        pthread_mutex_unlock(&lock);
        return AVERROR_EXIT;
    }
    unsigned c = r->cursor, drops = 0;
    uint64_t block = r->pos / FILM_BLOCK_BYTES;
    FilmMessage dropped[FILM_LENT], *here = &ahead[c][block % FILM_LENT];
    int still = here->kind && first[c] == block && first_run[c] == r->run;
    first[c] = block;
    first_run[c] = r->run;
    none[c].kind = 0;
    for (unsigned i = 0; i < FILM_LENT; ++i)
        if (ahead[c][i].kind && !within(c, ahead[c][i].run, ahead[c][i].have.block)) {
            dropped[drops++] = ahead[c][i];
            ahead[c][i].kind = 0;
        }
    pthread_mutex_unlock(&lock);
    // Before NEED, so that the app knows which blocks are still here.
    for (unsigned i = 0; i < drops; ++i) back(dropped[i].run, dropped[i].have.loan, 0);
    if (!still) put((FilmMessage){ .kind = FILM_NEED, .run = r->run,
        .need = { .byte = r->pos, .cursor = r->cursor } });
    pthread_mutex_lock(&lock);
    while (!here->kind && !none[c].kind && (protect || !r->run || !stale(r))) {
        if (protect && timed_out(r)) break;
        if (protect && stale(r) && (r->cursor == FILM_AUDIO || !queued)) {
#ifdef __APPLE__
            struct timespec now;
            clock_gettime(CLOCK_MONOTONIC, &now);
            struct timespec left = {r->deadline.tv_sec - now.tv_sec, r->deadline.tv_nsec - now.tv_nsec};
            if (left.tv_nsec < 0) { --left.tv_sec; left.tv_nsec += 1000000000; }
            if (left.tv_sec >= 0) pthread_cond_timedwait_relative_np(&changed, &lock, &left);
#else
            pthread_cond_clockwait(&changed, &lock, CLOCK_MONOTONIC, &r->deadline);
#endif
        } else if (r->cursor == FILM_AUDIO) pthread_cond_wait(&changed, &lock);
        else wait_for_input();
    }
    FilmMessage m = here->kind ? *here : none[c];
    pthread_mutex_unlock(&lock);
    if (!m.kind) return AVERROR_EXIT;
    if (m.kind == FILM_NONE) return m.none.reason == FILM_PAST_END ? AVERROR_EOF : AVERROR(EIO);
    unsigned from = r->pos % FILM_BLOCK_BYTES;
    int n = m.have.valid > from ? FFMIN(left, FFMIN(size, (int)(m.have.valid - from))) : 0;
    memcpy(dst, blocks + (size_t)m.have.slot * FILM_BLOCK_BYTES + from, n);
    if (!n) return AVERROR_EOF;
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
    int avi, still;
    int hevc_nal_width;
    unsigned flags, rotation;
} Film;

// FFmpeg also represents full-range 8-bit planar pictures as separate formats.
static unsigned range(int format, enum AVColorRange color_range) {
    if (format == AV_PIX_FMT_YUVJ420P || format == AV_PIX_FMT_YUVJ422P ||
        format == AV_PIX_FMT_YUVJ444P) return AVCOL_RANGE_JPEG;
    return color_range;
}

enum { HEVC_ANNEX_B = -1, HEVC_SPS_NAL = 33, HEVC_CONFIG_BYTES = 23 };

/* A higher temporal layer can reference a picture marked non-reference
 * in a lower layer. Require layer zero and temporal ID zero, also in SPS. */
static int single_hevc_nal(const uint8_t *data, size_t size) {
    return size >= 2 && !(data[0] & 0x81) && data[1] == 1 &&
        (data[0] >> 1 != HEVC_SPS_NAL || (size >= 3 && !(data[2] & 0x0e)));
}

/* MP4 and Matroska can describe length-prefixed samples with hvcC. In
 * addition to its layer count, check the parameter sets it actually carries. */
static unsigned hevc_nal_width(const AVCodecParameters *p) {
    if (p->codec_id != AV_CODEC_ID_HEVC || p->extradata_size < HEVC_CONFIG_BYTES) return 0;
    const uint8_t *data = p->extradata;
    if (data[0] != 1 || ((data[21] >> 3) & 7) != 1) return 0;
    unsigned width = (data[21] & 3) + 1, arrays = data[22];
    size_t size = p->extradata_size - HEVC_CONFIG_BYTES;
    data += HEVC_CONFIG_BYTES;
    int sps = 0;
    for (unsigned i = 0; i < arrays; ++i) {
        if (size < 3) return 0;
        unsigned type = data[0] & 0x3f, count = AV_RB16(data + 1);
        data += 3;
        size -= 3;
        for (unsigned j = 0; j < count; ++j) {
            if (size < 2) return 0;
            unsigned length = AV_RB16(data);
            data += 2;
            size -= 2;
            if (length > size || !single_hevc_nal(data, length) || data[0] >> 1 != type) return 0;
            if (type == HEVC_SPS_NAL) sps = 1;
            data += length;
            size -= length;
        }
    }
    return sps && !size ? width : 0;
}

static int single_hevc_annex_b(const uint8_t *data, size_t size, int needs_sps) {
    const char start_code[] = {0, 0, 1};
    const uint8_t *end = data + size, *start = memmem(data, size, start_code, sizeof start_code);
    if (!start) return 0;
    for (const uint8_t *p = data; p < start; ++p)
        if (*p) return 0;
    int sps = 0;
    do {
        const uint8_t *nal = start + sizeof start_code;
        start = memmem(nal, end - nal, start_code, sizeof start_code);
        const uint8_t *stop = start ? start : end;
        while (stop > nal && !stop[-1]) --stop;
        if (!single_hevc_nal(nal, stop - nal)) return 0;
        if (nal[0] >> 1 == HEVC_SPS_NAL) sps = 1;
    } while (start);
    return !needs_sps || sps;
}

static int single_hevc_packet(const AVPacket *p, int width) {
    if (p->size <= 0 || av_packet_get_side_data(p, AV_PKT_DATA_NEW_EXTRADATA, NULL)) return 0;
    if (width == HEVC_ANNEX_B) return single_hevc_annex_b(p->data, p->size, 0);
    const uint8_t *data = p->data;
    size_t size = p->size;
    while (size) {
        if (size < (unsigned)width) return 0;
        uint32_t length = 0;
        for (int i = 0; i < width; ++i) length = (length << 8) | data[i];
        data += width;
        size -= width;
        if (length > size || !single_hevc_nal(data, length)) return 0;
        data += length;
        size -= length;
    }
    return 1;
}

/* The wire carries clockwise quarter turns. Leave other transforms alone. */
static unsigned rotation(const uint8_t *data, size_t size, unsigned fallback) {
    int32_t matrix[9];
    if (size < sizeof matrix) return fallback;
    memcpy(matrix, data, sizeof matrix);
    if ((double)matrix[0] * matrix[4] <= (double)matrix[1] * matrix[3]) return fallback;
    double angle = -av_display_rotation_get(matrix);
    if (!isfinite(angle)) return fallback;
    long turn = lround(angle / 90);
    if (fabs(angle - 90 * turn) > 0.5) return fallback;
    return (unsigned)((turn + 4) % 4) * 90;
}

static int open_decoder(Film *f, const AVCodec *decoder, int threads) {
    AVCodecParameters *p = f->video->codecpar;
    f->codec = avcodec_alloc_context3(decoder);
    if (!f->codec || avcodec_parameters_to_context(f->codec, p) < 0) return 0;
    /* MPEG-4 also checks its padded work buffers. The visible dimensions
     * and exact slot capacity are checked separately before copying out. */
    f->codec->max_pixels = (int64_t)(limits.open.max_width + 128) * (limits.open.max_height + 128);
    f->codec->thread_count = threads;
#ifdef __linux__
    if (chip) f->codec->thread_count = 1;
#endif
    // H.264 can otherwise conceal broken references and return an
    // unmarked duplicate. Let decode_to recover at a clean keyframe.
    if (p->codec_id == AV_CODEC_ID_H264) f->codec->err_recognition |= AV_EF_EXPLODE;
    f->codec->pkt_timebase = f->video->time_base;
#ifdef __linux__
    if (!chip_use(f->codec)) return 0;
#endif
    return avcodec_open2(f->codec, decoder, NULL) >= 0;
}

static void close_film(AVFormatContext **format) {
    AVIOContext *io = *format ? (*format)->pb : NULL;
    avformat_close_input(format);
    if (!io) return;
    av_freep(&io->buffer);
    avio_context_free(&io);
}

static int open_film(AVFormatContext **format, Reader *reader) {
    *format = NULL;
    AVFormatContext *s = avformat_alloc_context();
    uint8_t *buffer = av_malloc(FILM_BLOCK_BYTES);
    if (!s || !buffer) {
        av_free(buffer);
        avformat_free_context(s);
        return 0;
    }
    s->max_streams = FILM_MAX_TRACKS;
    /* Only a film in pieces says its start. What comes first there can lie far
     * behind what comes later, and FFmpeg would take that for a clock that has
     * begun anew, as a recording's does. */
    if (limits.open.start_known) s->correct_ts_overflow = 0;
    /* Nor does the end of such a film say how long it is, and the sound never
     * asks. */
    s->skip_estimate_duration_from_pts = limits.open.start_known || reader->cursor == FILM_AUDIO;
    AVIOContext *pb = avio_alloc_context(buffer, FILM_BLOCK_BYTES, 0, reader, read_block, NULL, seek_byte);
    if (!pb) {
        av_free(buffer);
        avformat_free_context(s);
        return 0;
    }
    s->pb = pb;
    *format = s;
    if (avformat_open_input(format, NULL, NULL, NULL) < 0) {
        av_freep(&pb->buffer);
        avio_context_free(&pb);
        return 0;
    }
    if (avformat_find_stream_info(*format, NULL) < 0) {
        close_film(format);
        return 0;
    }
    return 1;
}

/* ISO 639-2, packed as KIND wants it, or 0. */
static uint32_t language(const AVStream *s) {
    const AVDictionaryEntry *e = av_dict_get(s->metadata, "language", NULL, 0);
    if (!e || strlen(e->value) != 3) return 0;
    const uint8_t *c = (const uint8_t *)e->value;
    return c[0] | c[1] << 8 | c[2] << 16;
}

/* One KIND for each sound track. Its stream number is what TRACK names. */
static unsigned announce_sound(const AVFormatContext *s) {
    unsigned n = 0;
    for (unsigned i = 0; i < s->nb_streams && n < FILM_MAX_TRACKS - 1; ++i) {
        const AVStream *a = s->streams[i];
        if (a->codecpar->codec_type != AVMEDIA_TYPE_AUDIO) continue;
        put((FilmMessage){ .kind = FILM_KIND, .track_info = {
            .stream = i, .start_us = origin, .type = FILM_AUDIO, .codec = a->codecpar->codec_tag, .language = language(a),
            .duration_us = s->duration == AV_NOPTS_VALUE ? 0 : s->duration } });
        ++n;
    }
    return n;
}

static int only_sound(const AVFormatContext *s);
static int announce_song(Film *f);
static _Noreturn void play_song(Film *f);

static int discover(Film *f, int announce, int threads) {
    if (!open_film(&f->format, &f->reader)) return 0;
    f->avi = !strcmp(f->format->iformat->name, "avi");
    const AVCodec *decoder = NULL;
    int index = av_find_best_stream(f->format, AVMEDIA_TYPE_VIDEO, -1, -1, &decoder, 0);
    // A film with a picture that this can't decode is no song.
    if (index < 0) return announce && only_sound(f->format) && announce_song(f);
    f->video = f->format->streams[index];
    AVCodecParameters *p = f->video->codecpar;
    f->hevc_nal_width = hevc_nal_width(p);
    if (p->codec_id == AV_CODEC_ID_HEVC && !f->hevc_nal_width && p->extradata_size > 0 &&
        !strcmp(f->format->iformat->name, "mpegts") &&
        single_hevc_annex_b(p->extradata, p->extradata_size, 1)) f->hevc_nal_width = HEVC_ANNEX_B;
    const AVPacketSideData *transform =
        av_packet_side_data_get(p->coded_side_data, p->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
    f->rotation = transform ? rotation(transform->data, transform->size, 0) : 0;
#ifdef __linux__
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
    origin = f->origin;
    pthread_mutex_unlock(&lock);
    put((FilmMessage){ .kind = FILM_KIND, .track_info = {
        .stream = index, .type = FILM_VIDEO, .width = p->width, .height = p->height,
        .codec = p->codec_tag, .start_us = f->origin, .range = range(p->format, p->color_range), .rotation = f->rotation,
        .duration_us = f->format->duration == AV_NOPTS_VALUE ? 0 : f->format->duration } });
    unsigned n = announce_sound(f->format);
    pthread_mutex_lock(&lock);
    sounds = n;
    pthread_mutex_unlock(&lock);
    put((FilmMessage){ .kind = FILM_READY, .ready = {1 + n, 1} });
    return 1;
}

enum { NOT_FOUND, FOUND, OVERSHOT, DRAINED, RECOVERED, BROKEN_TAIL };
enum { RECOVERY_PACKETS = 300 };

/* In the stream's own time base, covering all packets offered with
 * NONREF, including ones the decoder may have kept. */
typedef struct {
    int64_t goal, last;
    int uncertain;
} SeekDiscard;

/* When a packet is lost, the last good picture may still cover the goal. */
static int covers(Film *f, int64_t target) {
    if (!f->best->buf[0] || f->time > target) return 0;
    if (f->time == target) return 1;
    int64_t duration = av_rescale_q(f->best->duration, f->video->time_base, AV_TIME_BASE_Q);
    return f->time >= 0 && duration > target - f->time;
}

/* Return one whole picture in display order, including delayed pictures
 * after the last packet. Keep it in frame until the caller takes it. */
static int next_frame(Film *f, int seeking, SeekDiscard *discard) {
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
                pthread_mutex_lock(&lock);
                if (f->packet->pos >= 0) picture_byte = f->packet->pos;
                pthread_mutex_unlock(&lock);
                if (missing && missing < RECOVERY_PACKETS) ++missing;
                if (f->hevc_nal_width && !single_hevc_packet(f->packet, f->hevc_nal_width)) {
                    f->hevc_nal_width = 0;
                    if (discard) discard->uncertain = 1;
                }
                if (discard) {
                    AVPacket *p = f->packet;
                    if (p->pts == AV_NOPTS_VALUE || (p->flags & AV_PKT_FLAG_CORRUPT))
                        discard->uncertain = 1;
                    int64_t lead, edge;
                    if (!discard->uncertain && !last_packet_key && p->duration > 0 &&
                        !__builtin_mul_overflow(p->duration, 3, &lead) &&
                        !__builtin_add_overflow(p->pts, lead, &edge) && edge < discard->goal) {
                        f->codec->skip_frame = AVDISCARD_NONREF;
                        if (p->pts > discard->last) discard->last = p->pts;
                    }
                }
                rc = avcodec_send_packet(f->codec, f->packet);
                if (discard) f->codec->skip_frame = AVDISCARD_DEFAULT;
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
        if (pts == AV_NOPTS_VALUE) {
            // The last delayed AVI picture can have neither PTS nor DTS.
            if (!f->avi || !f->draining || missing || f->ahead == AV_NOPTS_VALUE ||
                f->frame->duration <= 0) continue;
            int64_t duration = av_rescale_q(f->frame->duration, v->time_base, AV_TIME_BASE_Q);
            if (duration <= 0 || __builtin_add_overflow(f->ahead, duration, &f->ahead)) return NOT_FOUND;
            return FOUND;
        }
        int64_t us = av_rescale_q(pts, v->time_base, AV_TIME_BASE_Q);
        if (__builtin_sub_overflow(us, f->origin, &us)) return NOT_FOUND;
        f->ahead = us;
        return missing ? RECOVERED : FOUND;
    }
}

static void preview_key(Film *f, int64_t target);

/* Keep the last whole frame at or before the goal. If deciding which
 * one required reading another, that is the first picture of playback. */
static int decode_to(Film *f, int64_t target, int before_first, int preview, SeekDiscard *discard) {
#ifdef __linux__
    /* It failed on the way here. Nobody asks the driver for more. */
    if (chip_broken) return NOT_FOUND;
#endif
    f->draining = 0;
    f->ahead = AV_NOPTS_VALUE;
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
        int result = next_frame(f, 1, discard);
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
        } else if (us > target && (!before_first || f->best->buf[0])) {
            return f->best->buf[0] ? FOUND : OVERSHOT;
        }
        av_frame_unref(f->best);
        av_frame_move_ref(f->best, f->frame);
        f->time = us;
        if (preview && (f->best->flags & AV_FRAME_FLAG_KEY)) preview_key(f, target);
#ifdef __linux__
        // It couldn't give that picture.
        if (chip_broken) return NOT_FOUND;
#endif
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

/* Decode an exact seek already positioned at start. If it needs a retry,
 * use the same start in the same clock, including a byte offset for TS. */
static int decode_seek(Film *f, int64_t target, int before_first, int64_t ts,
                       int64_t start, int flags, int may_discard) {
    int can_discard = may_discard && !before_first && f->codec->has_b_frames &&
        (f->codec->codec_id == AV_CODEC_ID_H264 || f->hevc_nal_width);
#ifdef __linux__
    if (chip) can_discard = 0;
#endif
    SeekDiscard discard = { .goal = ts, .last = AV_NOPTS_VALUE };
    int result = decode_to(f, target, before_first, 1, can_discard ? &discard : NULL);
    /* Don't settle on a different picture across a gap, or start SHOW
     * after a picture we might have skipped. Redo from the same key. */
    if (discard.last != AV_NOPTS_VALUE &&
        (discard.uncertain || result != FOUND || (f->flags & FILM_NEAREST) ||
         f->best->pts != f->best->best_effort_timestamp || discard.last >= f->best->pts)) {
        if (replaced(f) || f->reader.expired || seek_to(f, start, flags) < 0) return NOT_FOUND;
        f->flags = FILM_FINAL;
        f->retry_serial = 0;
        result = decode_to(f, target, before_first, 1, NULL);
    }
    return result;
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
    if (back <= 0) back = 1;
    for (int first = 0; key < 0 && !first && !replaced(f); ) {
        int64_t from = 0;
        int past = 0;
        first = __builtin_sub_overflow(ts, back, &from) || v->start_time == AV_NOPTS_VALUE || from <= v->start_time;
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
        if (back > INT64_MAX / 3) break;
        back *= 3;
    }
    return FFMAX(key, 0);
}

typedef struct {
    int64_t indexed, pos, at;
    int flags;
} SnapKey;
enum { SNAP_UNUSED, SNAP_RESEEK, SNAPPED };

static SnapKey index_key(AVStream *v, int64_t ts, int flags) {
    const AVIndexEntry *e = avformat_index_get_entry_from_timestamp(v, ts, flags);
    return e && (e->flags & AVINDEX_KEYFRAME) ?
        (SnapKey){ .indexed = e->timestamp, .pos = e->pos, .flags = AVSEEK_FLAG_BACKWARD } :
        (SnapKey){ .indexed = AV_NOPTS_VALUE };
}

/* MOV indexes decode times. Read just the indexed packet to get its
 * presentation time, with the same stream clock as the decoded picture. */
static int64_t key_pts(Film *f, SnapKey *key, int flags) {
    if (replaced(f) || seek_to(f, key->indexed, flags) < 0) return AV_NOPTS_VALUE;
    for (unsigned i = 0; i < 64 && !replaced(f); ++i) {
        if (av_read_frame(f->format, f->packet) < 0) break;
        int video = f->packet->stream_index == f->video->index;
        int64_t pts = (f->packet->flags & AV_PKT_FLAG_KEY) && f->packet->pos == key->pos ?
            f->packet->pts : AV_NOPTS_VALUE;
        av_packet_unref(f->packet);
        if (video) {
            if (pts != AV_NOPTS_VALUE) key->flags = flags;
            return pts;
        }
    }
    return AV_NOPTS_VALUE;
}

static int snap_time(Film *f, SnapKey *key, int mov) {
    int64_t pts = key->indexed;
    // The seek API interprets its argument as presentation time, so a
    // backwards seek at the indexed DTS can land a whole group earlier.
    if (mov) {
        pts = key_pts(f, key, 0);
        if (pts == AV_NOPTS_VALUE) pts = key_pts(f, key, AVSEEK_FLAG_BACKWARD);
    }
    if (pts == AV_NOPTS_VALUE) return 0;
    int64_t us = av_rescale_q(pts, f->video->time_base, AV_TIME_BASE_Q);
    return !__builtin_sub_overflow(us, f->origin, &key->at) && key->at >= 0;
}

/* Whether a key is too far from the goal by its decode time alone. A picture
 * shows after that, by less than a second, or hardly before it. To read a
 * key's own time is another place in the file: over a line, a new connection. */
static int too_far(Film *f, const SnapKey *key, int64_t target, int64_t slack) {
    int64_t us = av_rescale_q(key->indexed, f->video->time_base, AV_TIME_BASE_Q), gap;
    if (__builtin_sub_overflow(us, f->origin, &us) || __builtin_sub_overflow(us, target, &gap)) return 0;
    return gap >= 0 ? gap - AV_TIME_BASE / 2 > slack : -(gap + AV_TIME_BASE) > slack;
}

static int try_snap(Film *f, int64_t ts, int64_t target, int64_t slack, int mov) {
    AVStream *v = f->video;
    SnapKey keys[4] = {index_key(v, ts, AVSEEK_FLAG_BACKWARD), index_key(v, ts, 0)};
    unsigned sides = keys[0].indexed == keys[1].indexed ? 1 : 2, count = sides;
    int fallback = mov ? SNAP_RESEEK : SNAP_UNUSED;
    // An entry exactly at ts might show on the other side of the goal.
    // Also check the adjacent key on that side when MOV reorders a group.
    int64_t distance = INT64_MAX;
    SnapKey *best = NULL;
    for (unsigned i = 0; i < count; ++i) {
        SnapKey *k = &keys[i];
        if (k->indexed == AV_NOPTS_VALUE || (mov && too_far(f, k, target, slack))) continue;
        if (!snap_time(f, k, mov)) return fallback;
        if (mov && i == 0 && k->at > target && k->indexed > INT64_MIN + 1)
            keys[count++] = index_key(v, k->indexed - 1, AVSEEK_FLAG_BACKWARD);
        if (mov && i == sides - 1 && k->at < target && k->indexed < INT64_MAX)
            keys[count++] = index_key(v, k->indexed + 1, 0);
        int64_t gap = k->at <= target ? target - k->at : k->at - target;
        if (gap <= slack && (!best || gap < distance || (gap == distance && k->at < best->at))) {
            best = k;
            distance = gap;
        }
    }
    if (!best) return fallback;
    if (seek_to(f, best->indexed, best->flags) < 0) return SNAP_RESEEK;
    return decode_to(f, best->at, 0, 0, NULL) == FOUND && f->time == best->at &&
        (f->best->flags & AV_FRAME_FLAG_KEY) ? SNAPPED : SNAP_RESEEK;
}

static int jump(Film *f, int64_t target, int64_t hint, int64_t slack) {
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
        int result = decode_seek(f, target, before_first, ts, at, AVSEEK_FLAG_BYTE, hint < 0);
        // As below: what looks like damage may only be an open GOP.
        if ((result == OVERSHOT || (result == FOUND && (f->flags & FILM_NEAREST) && f->time > target)) && at && hint < 0) {
            at = shows == INT64_MIN ? 0 : find_key(f, shows - 1, &shows);
            f->flags = FILM_FINAL;
            if (seek_to(f, at, AVSEEK_FLAG_BYTE) < 0) return 0;
            result = decode_to(f, target, 0, 1, NULL);
        }
        return result == FOUND;
    }

    /* MP4 indexes keyframes by decode time. With an open GOP a keyframe
     * chosen there can show after the goal. Retry from one keyframe back. */
    int64_t earlier = AV_NOPTS_VALUE;
    int earlier_first = 0;
    int mov = strstr(s->iformat->name, "mp4") != NULL;
    if (!before_first && mov) {
        const AVIndexEntry *at = avformat_index_get_entry_from_timestamp(v, ts, AVSEEK_FLAG_BACKWARD);
        if (at && at->timestamp > INT64_MIN + 1) {
            const AVIndexEntry *prev = avformat_index_get_entry_from_timestamp(v, at->timestamp - 1,
                                                                              AVSEEK_FLAG_BACKWARD);
            if (prev) earlier = prev->timestamp;
        }
    }
    if (seek_to(f, ts, AVSEEK_FLAG_BACKWARD) < 0) return 0;
    if (!before_first && f->avi) {
        /* AVI can index the first packet at zero and display the first
         * picture later. Allow that delay only when we started at its first key. */
        const AVIndexEntry *first = avformat_index_get_entry(v, 0);
        const AVIndexEntry *at = avformat_index_get_entry_from_timestamp(v, ts, AVSEEK_FLAG_BACKWARD);
        before_first = first && at == first && (first->flags & AVINDEX_KEYFRAME);
        if (!before_first && at && at->timestamp > INT64_MIN + 1) {
            const AVIndexEntry *prev = avformat_index_get_entry_from_timestamp(v, at->timestamp - 1,
                                                                              AVSEEK_FLAG_BACKWARD);
            if (prev) {
                earlier = prev->timestamp;
                earlier_first = prev == first && (prev->flags & AVINDEX_KEYFRAME);
            }
        }
    }
    int indexed = mov || strstr(s->iformat->name, "matroska");
    if (slack > 0 && !before_first && (s->duration <= 0 || target < s->duration) && indexed) {
        int snapped = try_snap(f, ts, target, slack, mov);
        if (snapped == SNAPPED) return 1;
        // An uncertain key must not change the exact seek or its decoder.
        f->flags = FILM_FINAL;
        f->retry_serial = 0;
        if (snapped == SNAP_RESEEK && (replaced(f) || seek_to(f, ts, AVSEEK_FLAG_BACKWARD) < 0)) return 0;
    }
    int result = decode_seek(f, target, before_first, ts, ts, AVSEEK_FLAG_BACKWARD, indexed);
    // Missing references on the leading B frames of an open GOP can
    // look like damage. Try the earlier key before settling for NEAREST.
    if ((result == OVERSHOT || (result == FOUND && (f->flags & FILM_NEAREST))) &&
        earlier != AV_NOPTS_VALUE && seek_to(f, earlier, AVSEEK_FLAG_BACKWARD) >= 0) {
        f->flags = FILM_FINAL;
        result = decode_to(f, target, earlier_first, 1, NULL);
    }
    return result == FOUND;
}

/* Tells the app about the picture in `slot`. */
static int announce(Film *f, unsigned slot, uint64_t number, int layout, int bits,
                    const unsigned *offset, const unsigned *stride) {
    AVFrame *p = f->best;
    AVRational sar = av_guess_sample_aspect_ratio(f->format, f->video, p);
    if (sar.num <= 0 || sar.den <= 0) sar = (AVRational){1, 1};
    else {
        av_reduce(&sar.num, &sar.den, sar.num, sar.den, 65535);
        if (sar.num <= 0 || sar.den <= 0) sar = (AVRational){1, 1};
    }
    int64_t dur = p->duration > 0 ? av_rescale_q(p->duration, f->video->time_base, AV_TIME_BASE_Q) : 0;
    if (dur < 0) dur = 0;
    else if (dur > 3600000000000LL) dur = 3600000000000LL;
    const AVFrameSideData *transform = av_frame_get_side_data(p, AV_FRAME_DATA_DISPLAYMATRIX);
    unsigned turn = transform ? rotation(transform->data, transform->size, f->rotation) : f->rotation;
    unsigned field = FILM_PROGRESSIVE;
    if (p->flags & AV_FRAME_FLAG_INTERLACED)
        field = p->flags & AV_FRAME_FLAG_TOP_FIELD_FIRST ? FILM_TOP_FIRST : FILM_BOTTOM_FIRST;
    return send_record((FilmMessage){ .kind = FILM_PICTURE, .run = f->reader.run, .picture = {
        .picture = number, .slot = slot, .at_us = f->time,
        .duration_us = dur,
        .width = p->width, .height = p->height, .layout = layout, .bits = bits,
        .offset = {offset[0], offset[1], offset[2]}, .stride = {stride[0], stride[1], stride[2]},
        .sar_num = sar.num, .sar_den = sar.den, .matrix = p->colorspace, .rotation = turn, .field = field,
        .range = range(p->format, p->color_range), .primaries = p->color_primaries, .transfer = p->color_trc,
        .flags = f->flags | ((p->flags & AV_FRAME_FLAG_KEY) ? FILM_KEY : 0)
    } }, f->flags == FILM_KEY);
}

static int picture(Film *f, unsigned slot, uint64_t number) {
    uint8_t *dst = pixels + (size_t)slot * limits.open.picture_bytes;
    AVFrame *p = f->best;
#ifdef __linux__
    if (p->format == AV_PIX_FMT_VAAPI) {
        unsigned stride, colours;
        int bits;
        if (p->width <= 0 || p->height <= 0 || (unsigned)p->width > limits.open.max_width || (unsigned)p->height > limits.open.max_height ||
            !chip_fetch(p, dst, limits.open.picture_bytes, &stride, &colours, &bits)) return 0;
        return announce(f, slot, number, bits == 10 ? FILM_P010 : FILM_NV12, bits, (unsigned[3]){0, colours}, (unsigned[3]){stride, stride});
    }
#endif
    unsigned sample = 1, layout;
    switch (p->format) {
    case AV_PIX_FMT_YUV420P10LE:
        sample = 2;
        layout = FILM_YUV420P;
        break;
    case AV_PIX_FMT_YUV420P:
    case AV_PIX_FMT_YUVJ420P:
        layout = FILM_YUV420P;
        break;
    case AV_PIX_FMT_YUV422P:
    case AV_PIX_FMT_YUVJ422P:
        layout = FILM_YUV422P;
        break;
    case AV_PIX_FMT_YUV444P:
    case AV_PIX_FMT_YUVJ444P:
        layout = FILM_YUV444P;
        break;
    default:
        return 0;
    }
    if (p->width <= 0 || p->height <= 0 ||
        (unsigned)p->width > limits.open.max_width || (unsigned)p->height > limits.open.max_height)
        return 0;
    int bytes = av_image_get_buffer_size(p->format, p->width, p->height, 1);
    if (bytes <= 0 || (unsigned)bytes > limits.open.picture_bytes ||
        av_image_copy_to_buffer(dst, bytes, (const uint8_t *const *)p->data,
                                p->linesize, p->format, p->width, p->height, 1) != bytes) return 0;
    unsigned w = p->width, h = p->height;
    unsigned cw = layout == FILM_YUV444P ? w : (w + 1) / 2;
    unsigned ch = layout == FILM_YUV420P ? (h + 1) / 2 : h;
    unsigned y = w * sample, uv = cw * sample;
    return announce(f, slot, number, layout, sample == 2 ? 10 : 8,
                    (unsigned[3]){0, y*h, y*h + uv*ch}, (unsigned[3]){y, uv, uv});
}

static unsigned available(void) {
    for (unsigned i = 0; i < limits.open.pictures; ++i)
        if (!outstanding[i]) return i;
    return MAX_SLOTS;
}

static void preview_key(Film *f, int64_t target) {
    uint64_t run = f->reader.run;
    // Close targets tend to have their exact picture in the decoder's
    // reorder queue already. Avoid putting up a key just to replace it.
    if (preview_run == run || f->time < 0 || target - f->time < 250000) return;
    pthread_mutex_lock(&lock);
    unsigned slot = available();
    // Keep a slot for the final even if this preview is held by the app.
    unsigned spare = slot + 1;
    while (spare < limits.open.pictures && outstanding[spare]) ++spare;
    int send = goal.run == run && preview_allowed && spare < limits.open.pictures;
    if (send) outstanding[slot] = ++picture_number;
    pthread_mutex_unlock(&lock);
    if (!send) return;

    unsigned flags = f->flags;
    f->flags = FILM_KEY;
    int shown = picture(f, slot, picture_number);
    f->flags = flags;
    if (shown) preview_run = run;
    else {
        pthread_mutex_lock(&lock);
        outstanding[slot] = 0;
        pthread_mutex_unlock(&lock);
    }
}

/* Closing with unread input can hide TROUBLE behind a socket reset.
 * Keep taking messages and returning loans until the app ends the film. */
static _Noreturn void stop_film(unsigned code) {
    trouble(0, code);
    pthread_mutex_lock(&lock);
    for (;;) wait_for_input();
}

static void reopen(Film *f) {
    int threads = f->codec->thread_count;
#ifdef __linux__
    if (chip_broken) threads = video_threads;
    chip_broken = 0;
#endif
    av_packet_free(&f->packet);
    av_frame_free(&f->frame);
    av_frame_free(&f->best);
    avcodec_free_context(&f->codec);
    close_film(&f->format);
    *f = (Film){0};
    if (!discover(f, 0, threads)) stop_film(FILM_UNSUPPORTED);
}

static int seek_picture(Film *f, FilmMessage next) {
    int64_t slack = next.goal.mode == FILM_SNAP ? next.goal.slack_us : 0;
    if (jump(f, next.goal.at_us, next.goal.byte_hint, slack)) return 1;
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
    return current && jump(f, next.goal.at_us, next.goal.byte_hint, slack);
}

static int fits(unsigned count, unsigned bytes) {
    return count && count <= MAX_SLOTS && bytes && bytes <= FILM_POOL_BYTES / count;
}

#ifdef __linux__
/* The chip failed while the film played. The processor goes on with the picture after the one at `shown`. */
static int go_on(Film *f, uint64_t run, int64_t shown) {
    reopen(f);
    f->reader.run = run;
    // Nobody asked for a jump, so no keyframe from before may show.
    preview_run = run;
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
#ifdef __linux__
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
        int result = following && !f->frame->buf[0] ? next_frame(f, 0, NULL) : FOUND;
        pthread_mutex_lock(&lock);
        int current = goal.run == run;
        if (current && (result == FOUND || result == RECOVERED))
            outstanding[slot] = ++*number;
        // The sound begins with the picture that the jump ends on.
        if (current && !following) {
            settled = run;
            if (tune.run == run && tune.voice == goal.goal.voice) tune.at = f->time;
            pthread_cond_broadcast(&changed);
        }
        pthread_mutex_unlock(&lock);
        if (!current) return 1;
        if (result == DRAINED || result == BROKEN_TAIL) break;
#ifdef __linux__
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
#ifdef __linux__
            if (chip_broken) {
                if (!following) return 0;
                if (go_on(f, run, shown)) continue;
                pthread_mutex_lock(&lock);
                current = goal.run == run;
                pthread_mutex_unlock(&lock);
                if (!current) return 1;
            }
#endif
            // No other place would do better. The app has the film converted.
            stop_film(FILM_UNSUPPORTED);
        }
#ifdef __linux__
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
    ++workers_ready;
    pthread_cond_broadcast(&changed);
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
    if (f.still) play_song(&f);
    for (;;) {
        pthread_mutex_lock(&lock);
        while (goal.run == f.reader.run) wait_for_input();
        FilmMessage next = goal;
        pthread_mutex_unlock(&lock);
        f.reader.run = next.run;
        int found;
#ifdef __linux__
again:
#endif
        found = seek_picture(&f, next);
#ifdef __linux__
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
#ifdef __linux__
            if (chip_broken) goto broken;
#endif
            if (f.reader.expired) {
                reopen(&f);
                f.reader.run = next.run;
                found = 0;
            }
        }
        if (found) {
            int past_end = f.format->duration > 0 && next.goal.at_us >= f.format->duration &&
                f.time < next.goal.at_us;
            // Reordered AVI pictures can outlast the duration in the header.
            if (past_end && f.avi && (f.frame->buf[0] || covers(&f, next.goal.at_us))) past_end = 0;
            int done = deliver(&f, &picture_number, past_end);
#ifdef __linux__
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

#include "voice.inc"
#include "still.inc"

static uint8_t *pool(int fd, size_t bytes, int access) {
    struct stat st;
    if (fstat(fd, &st) || st.st_size < 0 || (uint64_t)st.st_size < bytes) _exit(1);
    void *p = mmap(NULL, bytes, access, MAP_SHARED, fd, 0);
    if (p == MAP_FAILED) _exit(1);
    return p;
}

/* Only advertise what this helper can deliver. The decoder names let the
 * app check which implementation the build actually contains. */
static int kinds(void) {
    static const enum AVCodecID ids[] = {
        AV_CODEC_ID_H264, AV_CODEC_ID_HEVC, AV_CODEC_ID_AV1,
        AV_CODEC_ID_MPEG4, AV_CODEC_ID_MPEG2VIDEO, AV_CODEC_ID_VP8, AV_CODEC_ID_VP9,
        AV_CODEC_ID_AAC, AV_CODEC_ID_AAC_LATM, AV_CODEC_ID_AC3, AV_CODEC_ID_EAC3, AV_CODEC_ID_DTS,
        AV_CODEC_ID_TRUEHD, AV_CODEC_ID_MLP, AV_CODEC_ID_OPUS, AV_CODEC_ID_VORBIS, AV_CODEC_ID_FLAC,
        AV_CODEC_ID_ALAC, AV_CODEC_ID_MP2, AV_CODEC_ID_MP3, AV_CODEC_ID_WMAV2, AV_CODEC_ID_WMAPRO,
        AV_CODEC_ID_PCM_S16LE, AV_CODEC_ID_PCM_S16BE, AV_CODEC_ID_PCM_S24LE, AV_CODEC_ID_PCM_S24BE,
        AV_CODEC_ID_PCM_S32LE, AV_CODEC_ID_PCM_F32LE, AV_CODEC_ID_PCM_U8, AV_CODEC_ID_PCM_BLURAY,
        AV_CODEC_ID_PCM_DVD
    };
    static const char *const lists[] = { "{\"video\":[", "],\"audio\":[", "],\"decoders\":[" };
    for (int list = 0; list < 3; ++list) {
        fputs(lists[list], stdout);
        const char *sep = "";
        for (unsigned i = 0; i < sizeof ids / sizeof ids[0]; ++i) {
            const AVCodec *codec = avcodec_find_decoder(ids[i]);
            if (!codec || (list < 2 && codec->type != (list ? AVMEDIA_TYPE_AUDIO : AVMEDIA_TYPE_VIDEO))) continue;
            printf("%s\"%s\"", sep, list == 2 ? codec->name : avcodec_get_name(ids[i]));
            sep = ",";
        }
    }
    return puts("],\"pixel_formats\":[\"yuv420p\",\"yuv420p10le\"]}") < 0;
}

int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "--kinds")) return kinds();
#ifdef __APPLE__
    if (argc != 1) return 1;
    long cpus = sysconf(_SC_NPROCESSORS_ONLN);
    video_threads = FFMAX(1, FFMIN(8, cpus));
#else
    if (argc >= 2 && !strcmp(argv[1], "--check-chip")) return peebee_check_chip(argc - 1, argv + 1);
    int use_chip = 0;
    if (argc == 2 && !strcmp(argv[1], "--chip")) use_chip = 1;
    else if (argc != 1) return 1;
    prctl(PR_SET_NAME, "peebee-decode", 0L, 0L, 0L);
    cpu_set_t cpus;
    if (sched_getaffinity(0, sizeof cpus, &cpus) == 0)
        video_threads = FFMAX(1, FFMIN(4, CPU_COUNT(&cpus)));
#endif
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
            if (m.kind == FILM_HAVE) back(m.run, m.have.loan, 1);
        }
    }
    blocks = pool(FILM_BLOCKS_FD, (size_t)limits.open.blocks * FILM_BLOCK_BYTES, PROT_READ);
    size_t capacity = limits.open.pictures ?
        (size_t)limits.open.picture_bytes * limits.open.pictures : FILM_POOL_BYTES;
    pixels = pool(FILM_PICTURES_FD, capacity, PROT_WRITE);
    close(FILM_BLOCKS_FD);
    close(FILM_PICTURES_FD);
    if (limits.open.sound_frames) ring = (float *)pool(FILM_SOUND_FD, (size_t)limits.open.sound_frames * 8, PROT_WRITE);
    close(FILM_SOUND_FD);
#ifdef __linux__
    if (use_chip) {
        /* Apply Landlock while single-threaded, before dlopen/vaInitialize can spawn driver
         * threads (such as Mesa's cs_queue), so every thread in the process inherits it. */
        if (confine_chip_landlock()) _exit(1);
        if (!peebee_va_load()) _exit(127);
        chip_find();
    }
#endif
    pthread_t worker, singer;
    pthread_mutex_lock(&lock);
    if (pthread_create(&worker, NULL, decode, NULL) || pthread_create(&singer, NULL, sing, NULL)) _exit(1);
    while (workers_ready < 2) pthread_cond_wait(&changed, &lock);
#ifdef __linux__
    if (chip ? confine_chip() : confine_film()) _exit(1);
#else
    if (confine_film()) _exit(1);
#endif
    confined = 1;
    pthread_cond_broadcast(&changed);
    pthread_mutex_unlock(&lock);
    for (;;) receive(take());
}
