/* Finds out by trying whether this computer's graphics chip decodes films right, and how fast.
 *
 *   peebee-client --check-chip FOLDER [CHIP]     with the films of films.mjs. CHIP is a file in /dev/dri, or else all of them are tried
 *
 * Drivers claim things that then fail, and nobody who works on Peebee has every chip. So six short films of our own are
 * decoded on the processor and on the chip, and each picture is compared with what it has to be. Each try is a process of
 * its own with a time limit, because a driver may crash or hang. The report goes to the standard output. It has no names,
 * addresses or paths in it, and nobody's own films are looked at.
 *
 * It ends with 0 if a chip did everything right, 1 if there is none that did, and 2 if it couldn't try at all. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_vaapi.h>
#include <libavutil/md5.h>
#include <va/va.h>
#include "../va_shim.h"
#include "confine.h"

/* Raise it when the report changes, so that two can be told apart. */
#define EDITION 1
#define FILMS 8
#define PICTURES 256
/* How long one try may take, in milliseconds. The tests have less patience. */
static int patience = 15000;
#define JUMPS 3

typedef struct { char name[64], file[32]; int width, height, bits, pictures; uint8_t sums[PICTURES][16]; } Film;

/* How a try went. Comes through a pipe from the process that made it, so nothing in it is taken for granted. */
enum { NOTHING, RIGHT, WRONG, CANT, FAILED, HUNG };
typedef struct {
    int how, wrong, shown;
    /* Milliseconds: starting the chip, the first picture, the exact one after a jump, and each when it just plays. */
    double start, first, exact, each;
    /* Processor time for each picture, in milliseconds. */
    double busy;
    char why[128];
} Went;

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
static double busy(void) {
    struct rusage u;
    getrusage(RUSAGE_SELF, &u);
    return (u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1e3 + (u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1e3;
}

/* --- One try, in a process of its own --- */

typedef struct { const uint8_t *bytes; int64_t size, at; } File;
typedef struct {
    File file;
    AVFormatContext *format;
    AVCodecContext *codec;
    AVStream *video;
    AVPacket *packet;
    AVFrame *frame, *copy;
    int chip, drained;
} Player;

static Went went;
static int report_to;

/* What FFmpeg last complained of, which says more than its error number. */
static char said[128];
static void listen_to(void *from, int level, const char *format, va_list args) {
    (void)from;
    if (level > AV_LOG_ERROR) return;
    char line[sizeof said];
    vsnprintf(line, sizeof line, format, args);
    line[strcspn(line, "\n")] = 0;
    /* No paths in the report. */
    if (line[0] && !strchr(line, '/')) memcpy(said, line, sizeof said);
}
static _Noreturn void finish(int how, const char *why) {
    went.how = how;
    if (why) snprintf(went.why, sizeof went.why, "%s%s%.80s", why, said[0] ? ": " : "", said);
    size_t off = 0;
    while (off < sizeof went) {
        ssize_t n = write(report_to, (const char *)&went + off, sizeof went - off);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        off += (size_t)n;
    }
    /* A broken driver shouldn't get another chance to hang while it is taken down. */
    _exit(off == sizeof went ? 0 : 1);
}

static int read_file(void *from, uint8_t *to, int size) {
    File *f = from;
    if (f->at >= f->size) return AVERROR_EOF;
    if (size > f->size - f->at) size = f->size - f->at;
    memcpy(to, f->bytes + f->at, size);
    f->at += size;
    return size;
}
static int64_t seek_file(void *from, int64_t at, int whence) {
    File *f = from;
    if (whence == AVSEEK_SIZE) return f->size;
    if (whence == SEEK_CUR) at += f->at; else if (whence == SEEK_END) at += f->size; else if (whence != SEEK_SET) return AVERROR(EINVAL);
    if (at < 0) return AVERROR(EINVAL);
    return f->at = at;
}

static enum AVPixelFormat only_chip(AVCodecContext *c, const enum AVPixelFormat *offered) {
    (void)c;
    for (; *offered != AV_PIX_FMT_NONE; ++offered) if (*offered == AV_PIX_FMT_VAAPI) return *offered;
    return AV_PIX_FMT_NONE;
}

static void open_film(Player *p, const char *path) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    struct stat s;
    if (fd < 0 || fstat(fd, &s) || s.st_size <= 0) { if (fd >= 0) close(fd); finish(FAILED, "a film is missing"); }
    p->file = (File){ mmap(NULL, s.st_size, PROT_READ, MAP_PRIVATE | MAP_POPULATE, fd, 0), s.st_size, 0 };
    close(fd);
    if (p->file.bytes == MAP_FAILED) finish(FAILED, "a film can't be read");
    p->format = avformat_alloc_context();
    uint8_t *buf = av_malloc(65536);
    if (!p->format || !buf) { av_free(buf); finish(FAILED, "no memory"); }
    p->format->pb = avio_alloc_context(buf, 65536, 0, &p->file, read_file, NULL, seek_file);
    if (!p->format->pb) { av_free(buf); finish(FAILED, "no memory"); }
    if (avformat_open_input(&p->format, NULL, NULL, NULL) < 0 || avformat_find_stream_info(p->format, NULL) < 0 || p->format->nb_streams < 1)
        finish(FAILED, "a film can't be opened");
    p->video = p->format->streams[0];
    p->packet = av_packet_alloc();
    p->frame = av_frame_alloc();
    p->copy = av_frame_alloc();
    if (!p->packet || !p->frame || !p->copy) finish(FAILED, "no memory");
}

static void open_decoder(Player *p, AVBufferRef *device, int threads) {
    /* FFmpeg's own one for AV1 only works with a chip. */
    int av1 = p->video->codecpar->codec_id == AV_CODEC_ID_AV1;
    const AVCodec *decoder = av1 ? avcodec_find_decoder_by_name(device ? "av1" : "libdav1d") : avcodec_find_decoder(p->video->codecpar->codec_id);
    p->codec = decoder ? avcodec_alloc_context3(decoder) : NULL;
    if (!p->codec || avcodec_parameters_to_context(p->codec, p->video->codecpar) < 0) finish(FAILED, "no decoder");
    p->codec->pkt_timebase = p->video->time_base;
    p->codec->thread_count = device ? 1 : threads;
    if (device) {
        p->codec->hw_device_ctx = av_buffer_ref(device);
        p->codec->get_format = only_chip;
        /* Those that a player holds on to while it shows them. */
        p->codec->extra_hw_frames = 4;
    }
    if (avcodec_open2(p->codec, decoder, NULL) < 0) finish(CANT, "the decoder doesn't start");
    p->chip = device != NULL;
}

/* The next picture, in ordinary memory, in `p->frame` or `p->copy`. NULL at the end. */
static AVFrame *next(Player *p) {
    for (;;) {
        av_frame_unref(p->frame);
        int r = avcodec_receive_frame(p->codec, p->frame);
        if (r == 0) {
            if (!p->chip) return p->frame;
            if (p->frame->format != AV_PIX_FMT_VAAPI) finish(CANT, "the chip doesn't take it");
            /* The same memory again, as the player's slots are. */
            r = av_hwframe_transfer_data(p->copy, p->frame, 0);
            if (r < 0) finish(FAILED, "the picture can't be fetched from the chip");
            p->copy->pts = p->frame->pts;
            p->copy->width = p->frame->width;
            p->copy->height = p->frame->height;
            return p->copy;
        }
        if (r == AVERROR_EOF) return NULL;
        if (r != AVERROR(EAGAIN)) finish(went.shown ? FAILED : CANT, went.shown ? "it stops in the middle" : "it can't decode this");
        r = av_read_frame(p->format, p->packet);
        if (r < 0) {
            if (p->drained) return NULL;
            p->drained = 1;
            avcodec_send_packet(p->codec, NULL);
            continue;
        }
        r = avcodec_send_packet(p->codec, p->packet);
        av_packet_unref(p->packet);
        if (r < 0) finish(went.shown ? FAILED : CANT, went.shown ? "it stops in the middle" : "it can't decode this");
    }
}

static void jump(Player *p, int64_t pts) {
    if (av_seek_frame(p->format, p->video->index, pts, AVSEEK_FLAG_BACKWARD) < 0) finish(FAILED, "a film can't be searched");
    avcodec_flush_buffers(p->codec);
    p->drained = 0;
}

/* The MD5 of the picture as planar YUV, as films.txt has it. The chip gives both colours in turns, and 10 bits in the upper ones. */
static void sum(const AVFrame *f, uint8_t out[16]) {
    static struct AVMD5 *md5;
    static uint8_t *row;
    if (!md5) { md5 = av_md5_alloc(); row = malloc(65536); }
    if (!md5 || !row || f->width > 16384) finish(FAILED, "no memory");
    int wide = f->format == AV_PIX_FMT_YUV420P10 || f->format == AV_PIX_FMT_P010, mixed = f->format == AV_PIX_FMT_NV12 || f->format == AV_PIX_FMT_P010;
    if (!wide && !mixed && f->format != AV_PIX_FMT_YUV420P) finish(WRONG, "it gives another kind of picture");
    av_md5_init(md5);
    for (int plane = 0; plane < 3; ++plane) {
        int w = plane ? (f->width + 1) / 2 : f->width, h = plane ? (f->height + 1) / 2 : f->height, from = mixed && plane ? 1 : plane;
        for (int y = 0; y < h; ++y) {
            const uint8_t *line = f->data[from] + (ptrdiff_t)y * f->linesize[from];
            int pair = mixed && plane, second = plane - 1;
            if (!mixed) { av_md5_update(md5, line, (size_t)w << wide); continue; }
            if (wide) {
                const uint16_t *in = (const uint16_t *)line; uint16_t *to = (uint16_t *)row;
                for (int x = 0; x < w; ++x) to[x] = (pair ? in[2 * x + second] : in[x]) >> 6;
            } else for (int x = 0; x < w; ++x) row[x] = pair ? line[2 * x + second] : line[x];
            av_md5_update(md5, row, (size_t)w << wide);
        }
    }
    av_md5_final(md5, out);
}

/* `node` is the chip, or NULL for the processor. */
static _Noreturn void try(const Film *film, const char *folder, const char *node, int threads) {
    av_log_set_callback(listen_to);
    char path[4096];
    snprintf(path, sizeof path, "%s/%s", folder, film->file);
    Player p = {0};
    open_film(&p, path);
    AVBufferRef *device = NULL;
    double begun = now();
    if (node) {
        if (confine_chip_landlock()) finish(FAILED, "the sandbox failed");
        if (av_hwdevice_ctx_create(&device, AV_HWDEVICE_TYPE_VAAPI, node, NULL, 0) < 0) finish(CANT, "the driver doesn't start");
        if (confine_chip()) finish(FAILED, "the sandbox failed");
    }
    went.start = now() - begun;
    open_decoder(&p, device, threads);
    jump(&p, 0);
    begun = now();
    AVFrame *f = next(&p);
    if (!f) finish(CANT, "no picture comes");
    went.first = now() - begun;
    /* Every picture against what it has to be. */
    int64_t times[PICTURES];
    for (; f; f = next(&p)) {
        uint8_t is[16];
        if (went.shown == film->pictures) finish(WRONG, "too many pictures");
        if (f->width != film->width || f->height != film->height) finish(WRONG, "another size");
        sum(f, is);
        went.wrong += memcmp(is, film->sums[went.shown], 16) != 0;
        times[went.shown++] = f->pts;
    }
    if (went.shown != film->pictures) finish(WRONG, "pictures are missing");
    /* Just before the next keyframe is the longest way. The middle one of three counts. */
    double took[JUMPS];
    int goals[JUMPS] = { 47, 71, 40 };
    for (int i = 0; i < JUMPS; ++i) {
        int goal = goals[i] % film->pictures;
        begun = now();
        jump(&p, times[goal]);
        while ((f = next(&p)) && f->pts < times[goal]) {}
        took[i] = now() - begun;
        uint8_t is[16];
        if (!f || f->pts != times[goal]) finish(WRONG, "a jump doesn't arrive");
        sum(f, is);
        if (memcmp(is, film->sums[goal], 16)) ++went.wrong;
    }
    for (int i = 0; i < JUMPS; ++i) for (int j = i + 1; j < JUMPS; ++j) if (took[j] < took[i]) { double t = took[i]; took[i] = took[j]; took[j] = t; }
    went.exact = took[JUMPS / 2];
    /* Once more without looking, for the time. */
    jump(&p, 0);
    double work = busy();
    int n = 0;
    begun = now();
    while (next(&p)) ++n;
    went.each = n ? (now() - begun) / n : 0;
    went.busy = n ? (busy() - work) / n : 0;
    said[0] = 0;
    finish(went.wrong ? WRONG : RIGHT, NULL);
}

/* What the driver calls itself. */
static _Noreturn void ask_name(const char *node) {
    av_log_set_callback(listen_to);
    if (confine_chip_landlock()) finish(FAILED, "the sandbox failed");
    AVBufferRef *device = NULL;
    if (av_hwdevice_ctx_create(&device, AV_HWDEVICE_TYPE_VAAPI, node, NULL, 0) < 0) finish(CANT, "the driver doesn't start");
    if (confine_chip()) finish(FAILED, "the sandbox failed");
    const char *name = vaQueryVendorString(((AVVAAPIDeviceContext *)((AVHWDeviceContext *)device->data)->hwctx)->display);
    snprintf(went.why, sizeof went.why, "%s", name ? name : "a driver without a name");
    said[0] = 0;
    finish(RIGHT, NULL);
}

/* --- The report --- */

/* Runs one try in a process of its own. It has `patience`. */
static Went run(const Film *film, const char *folder, const char *node, int threads) {
    Went w = { .how = FAILED };
    int ends[2];
    fflush(stdout);
    if (pipe2(ends, O_CLOEXEC)) { snprintf(w.why, sizeof w.why, "no pipe"); return w; }
    pid_t pid = fork();
    if (pid == 0) {
        close(ends[0]);
        report_to = ends[1];
        /* Drivers like to talk. */
        int quiet = open("/dev/null", O_RDWR);
        if (quiet >= 0) { dup2(quiet, 0); dup2(quiet, 1); dup2(quiet, 2); if (quiet > 2) close(quiet); }
        struct rlimit none = {0};
        setrlimit(RLIMIT_CORE, &none);
        if (film) try(film, folder, node, threads); else ask_name(node);
    }
    close(ends[1]);
    if (pid < 0) { close(ends[0]); snprintf(w.why, sizeof w.why, "no process"); return w; }
    size_t got = 0;
    Went in;
    double until = now() + patience;
    while (got < sizeof in) {
        double left = until - now();
        struct pollfd wait = { ends[0], POLLIN, 0 };
        int r = left > 0 ? poll(&wait, 1, (int)left + 1) : 0;
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) break;
        ssize_t n = read(ends[0], (char *)&in + got, sizeof in - got);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) break;
        got += n;
    }
    close(ends[0]);
    int hung = got < sizeof in && now() >= until, status = 0, over = 0;
    /* One that waits for its hardware can't even be killed, and then nobody waits for it. */
    kill(pid, hung ? SIGKILL : 0);
    for (int i = 0; i < 200 && !(over = waitpid(pid, &status, WNOHANG) == pid); ++i) usleep(10000);
    if (!over) { kill(pid, SIGKILL); waitpid(pid, &status, WNOHANG); }
    if (got == sizeof in && in.how > NOTHING && in.how <= FAILED) {
        in.why[sizeof in.why - 1] = 0;
        for (char *c = in.why; *c; ++c) if (*c < ' ' || *c > '~') *c = '?';
        return in;
    }
    if (hung) w.how = HUNG;
    snprintf(w.why, sizeof w.why, hung ? "it hangs" : over && WIFSIGNALED(status) ? "it crashes" : "it ends without a word");
    return w;
}

static int load(const char *folder, Film *films) {
    char path[4096], line[256];
    snprintf(path, sizeof path, "%s/films.txt", folder);
    FILE *f = fopen(path, "re");
    if (!f) return 0;
    int count = 0;
    while (count < FILMS && fgets(line, sizeof line, f)) {
        Film *x = &films[count];
        if (sscanf(line, "film|%63[^|]|%31[a-z.0-9]|%d|%d|%d|%d", x->name, x->file, &x->width, &x->height, &x->bits, &x->pictures) != 6 || x->pictures < 1 || x->pictures > PICTURES) break;
        int n = 0;
        for (; n < x->pictures && fgets(line, sizeof line, f); ++n) {
            unsigned b;
            int i = 0;
            for (; i < 16 && sscanf(line + 2 * i, "%2x", &b) == 1; ++i) x->sums[n][i] = b;
            if (i < 16) break;
        }
        if (n < x->pictures) break;
        ++count;
    }
    fclose(f);
    return count;
}

static void row(const char *way, Went w) {
    printf("  %-10s", way);
    if (w.how == CANT) { printf("can't: %s\n", w.why); return; }
    if (w.how == FAILED || w.how == HUNG) { printf("BROKEN: %s%s", w.why, w.shown ? "" : "\n"); if (w.shown) printf(", after %d pictures\n", w.shown); return; }
    if (w.how == WRONG && w.why[0]) { printf("WRONG: %s\n", w.why); return; }
    printf("first %6.1f   exact %6.1f   each %5.2f   processor %5.2f   ", w.first, w.exact, w.each, w.busy);
    if (w.wrong) printf("WRONG: %d of %d\n", w.wrong, w.shown + JUMPS); else printf("all right\n");
}

#ifdef CHECK_CHIP_EMBEDDED
int peebee_check_chip(int argc, char **argv) {
#else
int main(int argc, char **argv) {
#endif
    static Film films[FILMS];
    if (getenv("PEEBEE_CHIP_PATIENCE")) patience = atoi(getenv("PEEBEE_CHIP_PATIENCE"));
    int count = argc == 2 || argc == 3 ? load(argv[1], films) : 0;
    if (!count) { fprintf(stderr, "peebee-client: its films aren't there\n"); return 2; }
    if (!peebee_va_load()) {
        fprintf(stderr, "Two small packages are missing. On Ubuntu and Debian: sudo apt install libva2 libva-drm2\n"
                        "For newer Intel chips also: sudo apt install intel-media-va-driver\n");
        return 2;
    }
    int cores = sysconf(_SC_NPROCESSORS_ONLN), threads = cores < 1 ? 1 : cores > 4 ? 4 : cores;
    struct utsname system;
    uname(&system);
    char line[512], model[128] = "unknown";
    FILE *f = fopen("/proc/cpuinfo", "re");
    while (f && fgets(line, sizeof line, f)) if (sscanf(line, "model name : %127[^\n]", model) == 1) break;
    if (f) fclose(f);
    printf("Peebee's check of the graphics chip, edition %d. It takes about a minute.\nEverything it says is safe to share.\n\n", EDITION);
    printf("Processor: %s, %d threads\nSystem: Linux %s, %s, FFmpeg %s\n", model, cores, system.release, system.machine, av_version_info());
    char nodes[8][256];
    int chips = 0;
    for (int i = 128; i < 136; ++i) {
        if (argc == 3 && i > 128) break;
        int len = argc == 3 ? snprintf(nodes[chips], sizeof nodes[0], "%s", argv[2]) : snprintf(nodes[chips], sizeof nodes[0], "/dev/dri/renderD%d", i);
        if (len < 0 || (size_t)len >= sizeof nodes[0]) continue;
        if (access(nodes[chips], F_OK)) continue;
        if (access(nodes[chips], R_OK | W_OK)) { printf("Chip %d: this user may not use it. On most systems the group `render` may\n", chips + 1); continue; }
        Went w = run(NULL, NULL, nodes[chips], 1);
        printf("Chip %d: %s%s\n", chips + 1, w.how == RIGHT ? "" : "can't be used, ", w.why);
        if (w.how == RIGHT) ++chips;
    }
    if (!chips) printf("No chip that can be used for films was found.\n");
    printf("\nMilliseconds. first: the first picture. exact: the right one after a jump. each: when it just plays.\nprocessor: how long the processor works for each picture, on all its cores together (it may use %d).\n", threads);
    int good[8] = {0}, bad[8] = {0}, stuck[8] = {0};
    for (int i = 0; i < count; ++i) {
        printf("\n%s\n", films[i].name);
        row("processor", run(&films[i], argv[1], NULL, threads));
        for (int c = 0; c < chips; ++c) {
            char way[16];
            snprintf(way, sizeof way, chips > 1 ? "chip %d" : "chip", c + 1);
            /* A chip that hangs may take the whole screen along, so it isn't asked again. */
            if (stuck[c]) { printf("  %-10snot tried, because it hung\n", way); continue; }
            Went w = run(&films[i], argv[1], nodes[c], 1);
            row(way, w);
            stuck[c] = w.how == HUNG;
            if (w.how == RIGHT) ++good[c]; else if (w.how != CANT) ++bad[c];
        }
    }
    int any = 0;
    printf("\n");
    for (int c = 0; c < chips; ++c) {
        printf("Chip %d: %d of %d kinds of film right%s\n", c + 1, good[c], count, bad[c] ? ", and some wrong or broken. Peebee wouldn't use it" : good[c] ? "" : ", it can't decode any");
        any |= good[c] && !bad[c];
    }
    return any ? 0 : 1;
}
