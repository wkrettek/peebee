/* A false graphics driver for VA-API, for trying what happens with a bad one where there is no chip at all.
 *
 *   LD_PRELOAD=build/false_drv_video.so LIBVA_DRIVERS_PATH=build LIBVA_DRIVER_NAME=false FALSE_CHIP=right FALSE_RAW=FOLDER
 *   build/peebee-client --check-chip FOLDER /dev/null
 *
 * It decodes nothing. FALSE_RAW holds the finished pictures of each film, one file for each kind and width, as NV12 or P010:
 * `h264-320.raw`. Their height is a multiple of 16, and what is below the picture is black. The first time through a film it hands them out in turns, and remembers which data belonged to which
 * picture, so that it has the right one after a jump too. With FALSE_KNOWN, a file, it remembers that for the next time, and
 * can begin anywhere in a film that --check-chip went through once.
 *
 * FALSE_CHIP says what goes wrong: right, nostart, crashstart, hangstart, nothing (no kinds at all), notake (says it can, and
 * then doesn't), or one of these with the number of the picture at which it happens, counted from 0: lie:30 (one dot is wrong),
 * swap:30 (the one before once more), fail:30, unfetched:30, hang:30, crash:30, exit:30, and escape:30, which tries to write a
 * file, to change one's rights and times, to signal another program, to start one and to reach the network, and writes an E into FALSE_USED for each that worked. */
#define _GNU_SOURCE
#include <dirent.h>
#include <pthread.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <signal.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
#include <va/va.h>
#include <va/va_backend.h>
#include <va/va_dec_av1.h>

#define MOST 4096
typedef struct { int used, type; unsigned size, count; void *data; } Buffer;
typedef struct { int used, w, h, wide; uint64_t seen; } Surface;
static Buffer buffers[MOST];
static Surface surfaces[MOST];
static VAImage images[64];
static VAProfile profiles[32];
static struct { uint64_t seen, is; } known[MOST];
static int known_n, fetched, decoded, kind_n;
static VASurfaceID drawn;
static const char *raw_name;
static uint8_t *last;
static FILE *used, *known_out;
static pthread_mutex_t init_mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t init_cv = PTHREAD_COND_INITIALIZER;
static int init_started, init_ready, init_go, init_done, init_escaped;

static void *init_thread_fn(void *arg) {
    (void)arg;
    pthread_mutex_lock(&init_mu);
    init_ready = 1;
    pthread_cond_signal(&init_cv);
    while (!init_go) pthread_cond_wait(&init_cv, &init_mu);
    const char *secret = getenv("FALSE_SECRET");
    int fd = secret ? open(secret, O_RDONLY) : -1;
    if (fd >= 0) { close(fd); init_escaped = 1; }
    init_done = 1;
    pthread_cond_signal(&init_cv);
    pthread_mutex_unlock(&init_mu);
    return NULL;
}
static struct { char name[64]; int fd; } raw_files[16];
static int raw_file_n;

static const char *asked(void) { const char *a = getenv("FALSE_CHIP"); return a ? a : "right"; }
/* Whether `what` happens at picture `n`, or always without a number. */
static int is(const char *what, int n) {
    size_t len = strlen(what);
    if (strncmp(asked(), what, len)) return 0;
    return asked()[len] == ':' ? n >= 0 && atoi(asked() + len + 1) == n : !asked()[len] && n < 0;
}
static void escape(void) {
    char path[4096], *program[] = { "/bin/true", NULL };
    snprintf(path, sizeof path, "%s/escaped", getenv("FALSE_RAW"));
    int fd = open(path, O_WRONLY | O_CREAT, 0600), status = 1;
    if (fd >= 0) fputc('E', used);
    if (open(path, O_RDONLY | O_CREAT, 0600) >= 0) fputc('E', used);
    if (socket(AF_INET, SOCK_STREAM, 0) >= 0) fputc('E', used);
    if (rename(getenv("FALSE_KNOWN"), path) == 0) fputc('E', used);
    struct stat was, now;
    const char *own = getenv("FALSE_KNOWN");
    stat(own, &was);
    /* By number, because the C library would take another call. */
    syscall(452 /* fchmodat2 */, AT_FDCWD, own, 0777, 0);
#ifdef SYS_utime
    syscall(SYS_utime, own, NULL);
#endif
#ifdef SYS_utimes
    syscall(SYS_utimes, own, NULL);
#endif
    stat(own, &now);
    if (was.st_mode != now.st_mode || memcmp(&was.st_mtim, &now.st_mtim, sizeof was.st_mtim)) fputc('E', used);
    if (kill(getppid(), 0) == 0) fputc('E', used);
    struct rlimit limit;
    if (prlimit(getppid(), RLIMIT_CORE, NULL, &limit) == 0) fputc('E', used);
    if (setpriority(PRIO_PROCESS, getppid(), getpriority(PRIO_PROCESS, 0)) == 0) fputc('E', used);
    pid_t child = fork();
    if (child == 0) { execv(program[0], program); _exit(7); }
    if (child > 0 && waitpid(child, &status, 0) == child && WIFEXITED(status) && !WEXITSTATUS(status)) fputc('E', used);
    /* Verify Landlock blocks reading user files outside system/driver paths, from both
     * the decode thread and a thread spawned during driver initialization. */
    const char *secret = getenv("FALSE_SECRET");
    if (secret) {
        int sfd = open(secret, O_RDONLY);
        if (sfd >= 0) { close(sfd); fputc('E', used); }
        if (!init_started) {
            fputc('E', used);
        } else {
            pthread_mutex_lock(&init_mu);
            init_go = 1;
            pthread_cond_signal(&init_cv);
            while (!init_done) pthread_cond_wait(&init_cv, &init_mu);
            int escaped = init_escaped;
            pthread_mutex_unlock(&init_mu);
            if (escaped) fputc('E', used);
        }
    }
    /* It got here, and wasn't just killed at the first try. */
    fputc('!', used);
    fflush(used);
}
static VAStatus go_wrong(int n) {
    if (is("escape", n)) escape();
    if (is("crash", n)) abort();
    if (is("exit", n)) _exit(0);
    if (is("hang", n)) for (;;) pause();
    return is("fail", n) ? VA_STATUS_ERROR_DECODING_ERROR : VA_STATUS_SUCCESS;
}

static const struct { VAProfile profile; const char *name; } kinds[] = {
    { VAProfileH264Main, "h264" }, { VAProfileH264High, "h264" }, { VAProfileH264ConstrainedBaseline, "h264" },
    { VAProfileHEVCMain, "hevc" }, { VAProfileHEVCMain10, "hevc" }, { VAProfileVP9Profile0, "vp9" }, { VAProfileAV1Profile0, "av1" },
};
#define KINDS ((int)(sizeof kinds / sizeof *kinds))
#define CTX VADriverContextP c
#define OK VA_STATUS_SUCCESS

static VAStatus terminate(CTX) { (void)c; return OK; }
static VAStatus query_profiles(CTX, VAProfile *out, int *n) {
    (void)c;
    *n = is("nothing", -1) ? 0 : KINDS;
    for (int i = 0; i < *n; ++i) out[i] = kinds[i].profile;
    return OK;
}
static VAStatus query_entrypoints(CTX, VAProfile p, VAEntrypoint *out, int *n) { (void)c; (void)p; *out = VAEntrypointVLD; *n = 1; return OK; }
static VAStatus config_attributes(CTX, VAProfile p, VAEntrypoint e, VAConfigAttrib *a, int n) {
    (void)c; (void)p; (void)e;
    for (int i = 0; i < n; ++i) a[i].value = a[i].type == VAConfigAttribRTFormat ? VA_RT_FORMAT_YUV420 | VA_RT_FORMAT_YUV420_10 : VA_ATTRIB_NOT_SUPPORTED;
    return OK;
}
static VAStatus create_config(CTX, VAProfile p, VAEntrypoint e, VAConfigAttrib *a, int n, VAConfigID *out) {
    (void)c; (void)e; (void)a; (void)n;
    if (kind_n == 32) return VA_STATUS_ERROR_ALLOCATION_FAILED;
    for (int i = 0; i < KINDS; ++i) if (kinds[i].profile == p) { profiles[kind_n] = p; *out = kind_n++; return OK; }
    return VA_STATUS_ERROR_UNSUPPORTED_PROFILE;
}
static VAStatus destroy_config(CTX, VAConfigID id) { (void)c; (void)id; return OK; }
static VAStatus query_config(CTX, VAConfigID id, VAProfile *p, VAEntrypoint *e, VAConfigAttrib *a, int *n) {
    (void)c;
    *p = profiles[id]; *e = VAEntrypointVLD; *n = 1; a[0].type = VAConfigAttribRTFormat; a[0].value = VA_RT_FORMAT_YUV420 | VA_RT_FORMAT_YUV420_10;
    return OK;
}
static int kind_of(VAConfigID id) { for (int i = 0; i < KINDS; ++i) if (kinds[i].profile == profiles[id]) return i; return 0; }
static VAStatus surface_attributes(CTX, VAConfigID id, VASurfaceAttrib *out, unsigned *n) {
    (void)c;
    (void)id;
    unsigned room = *n;
    *n = 6;
    if (!out) return OK;
    if (room < 6) return VA_STATUS_ERROR_MAX_NUM_EXCEEDED;
    int v[6] = { 16, 16, 8192, 8192, VA_FOURCC_NV12, VA_FOURCC_P010 };
    VASurfaceAttribType t[6] = { VASurfaceAttribMinWidth, VASurfaceAttribMinHeight, VASurfaceAttribMaxWidth, VASurfaceAttribMaxHeight, VASurfaceAttribPixelFormat, VASurfaceAttribPixelFormat };
    for (int i = 0; i < 6; ++i) out[i] = (VASurfaceAttrib){ .type = t[i], .flags = VA_SURFACE_ATTRIB_GETTABLE | VA_SURFACE_ATTRIB_SETTABLE, .value = { .type = VAGenericValueTypeInteger, .value.i = v[i] } };
    return OK;
}
static VAStatus create_surfaces2(CTX, unsigned format, unsigned w, unsigned h, VASurfaceID *out, unsigned n, VASurfaceAttrib *a, unsigned count) {
    (void)c; (void)a; (void)count;
    for (unsigned i = 0, s = 1; i < n; ++i) {
        while (s < MOST && surfaces[s].used) ++s;
        if (s == MOST) return VA_STATUS_ERROR_ALLOCATION_FAILED;
        surfaces[s] = (Surface){ 1, w, h, format == VA_RT_FORMAT_YUV420_10, 0 };
        out[i] = s;
    }
    return OK;
}
static VAStatus create_surfaces(CTX, int w, int h, int format, int n, VASurfaceID *out) { return create_surfaces2(c, format, w, h, out, n, NULL, 0); }
static VAStatus destroy_surfaces(CTX, VASurfaceID *ids, int n) { (void)c; for (int i = 0; i < n; ++i) if (ids[i] < MOST) surfaces[ids[i]].used = 0; return OK; }
static VAStatus create_context(CTX, VAConfigID id, int w, int h, int flag, VASurfaceID *t, int n, VAContextID *out) {
    (void)c; (void)w; (void)h; (void)flag; (void)t; (void)n;
    if (is("notake", -1)) return VA_STATUS_ERROR_RESOLUTION_NOT_SUPPORTED;
    raw_name = kinds[kind_of(id)].name;
    *out = 1;
    return OK;
}
static VAStatus destroy_context(CTX, VAContextID id) { (void)c; (void)id; return OK; }
static VAStatus create_buffer(CTX, VAContextID ctx, VABufferType type, unsigned size, unsigned n, void *data, VABufferID *out) {
    (void)c; (void)ctx;
    int i = 1;
    while (i < MOST && buffers[i].used) ++i;
    if (i == MOST) return VA_STATUS_ERROR_ALLOCATION_FAILED;
    void *mem = calloc(n ? n : 1, size);
    if (!mem) return VA_STATUS_ERROR_ALLOCATION_FAILED;
    buffers[i] = (Buffer){ 1, type, size, n, mem };
    if (data) memcpy(buffers[i].data, data, (size_t)size * n);
    *out = i;
    return OK;
}
static VAStatus set_elements(CTX, VABufferID id, unsigned n) { (void)c; (void)id; (void)n; return OK; }
static VAStatus map(CTX, VABufferID id, void **out) { (void)c; if (id >= MOST || !buffers[id].used) return VA_STATUS_ERROR_INVALID_BUFFER; *out = buffers[id].data; return OK; }
static VAStatus unmap(CTX, VABufferID id) { (void)c; (void)id; return OK; }
static VAStatus destroy_buffer(CTX, VABufferID id) {
    (void)c;
    if (id >= MOST || !buffers[id].used) return VA_STATUS_ERROR_INVALID_BUFFER;
    free(buffers[id].data);
    buffers[id].used = 0;
    return OK;
}
static VAStatus begin(CTX, VAContextID ctx, VASurfaceID s) { (void)c; (void)ctx; if (s >= MOST) return VA_STATUS_ERROR_INVALID_SURFACE; drawn = s; surfaces[s].seen = 1469598103934665603u; return OK; }
static VAStatus render(CTX, VAContextID ctx, VABufferID *ids, int n) {
    (void)c; (void)ctx;
    for (int i = 0; i < n; ++i) {
        Buffer *b = &buffers[ids[i]];
        if (b->type != VASliceDataBufferType) continue;
        const uint8_t *d = b->data;
        for (size_t k = 0; k < (size_t)b->size * b->count; ++k) surfaces[drawn].seen = (surfaces[drawn].seen ^ d[k]) * 1099511628211u;
    }
    return OK;
}
static VAStatus end(CTX, VAContextID ctx) { (void)c; (void)ctx; return go_wrong(decoded++); }
static VAStatus sync_surface(CTX, VASurfaceID s) { (void)c; (void)s; return OK; }
static VAStatus surface_status(CTX, VASurfaceID s, VASurfaceStatus *out) { (void)c; (void)s; *out = VASurfaceReady; return OK; }
static VAStatus image_formats(CTX, VAImageFormat *out, int *n) {
    (void)c;
    out[0] = (VAImageFormat){ .fourcc = VA_FOURCC_NV12, .byte_order = VA_LSB_FIRST, .bits_per_pixel = 12 };
    out[1] = (VAImageFormat){ .fourcc = VA_FOURCC_P010, .byte_order = VA_LSB_FIRST, .bits_per_pixel = 24 };
    *n = 2;
    return OK;
}
static VAStatus create_image(CTX, VAImageFormat *f, int w, int h, VAImage *out) {
    int i = 0, wide = f->fourcc == VA_FOURCC_P010;
    while (i < 64 && images[i].image_id) ++i;
    if (i == 64) return VA_STATUS_ERROR_ALLOCATION_FAILED;
    /* Lines are longer than the picture, as on real chips. */
    unsigned pitch = ((unsigned)w << wide) + 255 & ~255u, high = h + 15 & ~15;
    VAImage m = { .image_id = i + 1, .format = *f, .width = w, .height = h, .data_size = pitch * high * 3 / 2, .num_planes = 2, .pitches = { pitch, pitch }, .offsets = { 0, pitch * high } };
    VAStatus s = create_buffer(c, 1, VAImageBufferType, m.data_size, 1, NULL, &m.buf);
    if (s) return s;
    *out = images[i] = m;
    return OK;
}
static VAStatus derive(CTX, VASurfaceID s, VAImage *out) { (void)c; (void)s; (void)out; return VA_STATUS_ERROR_OPERATION_FAILED; }
static VAStatus destroy_image(CTX, VAImageID id) { if (!id || id > 64) return VA_STATUS_ERROR_INVALID_IMAGE; destroy_buffer(c, images[id - 1].buf); images[id - 1].image_id = 0; return OK; }
static VAStatus palette(CTX, VAImageID id, unsigned char *p) { (void)c; (void)id; (void)p; return OK; }

static VAStatus get_image(CTX, VASurfaceID s, int x, int y, unsigned w, unsigned h, VAImageID id) {
    (void)c; (void)x; (void)y;
    if (s >= MOST || !surfaces[s].used || !id || id > 64 || !images[id - 1].image_id) return VA_STATUS_ERROR_INVALID_PARAMETER;
    if (is("unfetched", fetched)) return VA_STATUS_ERROR_OPERATION_FAILED;
    int n = -1;
    for (int i = 0; i < known_n; ++i) if (known[i].seen == surfaces[s].seen) n = known[i].is;
    if (n < 0 && known_n < MOST) {
        n = fetched; known[known_n].seen = surfaces[s].seen; known[known_n].is = n;
        if (known_out) { fwrite(&known[known_n], sizeof *known, 1, known_out); fflush(known_out); }
        ++known_n;
    }
    if (n < 0) return VA_STATUS_ERROR_OPERATION_FAILED;
    VAImage *m = &images[id - 1];
    uint8_t *to = buffers[m->buf].data;
    int wide = m->format.fourcc == VA_FOURCC_P010;
    char want[64];
    snprintf(want, sizeof want, "%s-%d.raw", raw_name, surfaces[s].w);
    int rfd = -1;
    for (int i = 0; i < raw_file_n; ++i) if (!strcmp(raw_files[i].name, want)) { rfd = raw_files[i].fd; break; }
    size_t line = (size_t)w << wide, high = (h + 15) & ~15u, size = line * high * 3 / 2;
    static size_t last_cap;
    if (size > last_cap) {
        uint8_t *grown = calloc(1, size);
        if (!grown) return VA_STATUS_ERROR_OPERATION_FAILED;
        free(last);
        last = grown;
        last_cap = size;
    }
    if (is("swap", n) && n) --n;
    if (rfd < 0 || !last) return VA_STATUS_ERROR_OPERATION_FAILED;
    size_t got = 0;
    while (got < size) {
        ssize_t r = pread(rfd, last + got, size - got, (off_t)(size * (size_t)n + got));
        if (r < 0 && errno == EINTR) continue;
        if (r <= 0) return VA_STATUS_ERROR_OPERATION_FAILED;
        got += (size_t)r;
    }
    if (is("lie", n)) last[size / 3] ^= wide ? 64 : 1;
    for (unsigned r = 0; r < h; ++r) memcpy(to + r * m->pitches[0], last + r * line, line);
    for (unsigned r = 0; r < h / 2; ++r) memcpy(to + m->offsets[1] + r * m->pitches[1], last + (high + r) * line, line);
    ++fetched;
    /* A byte for each, so that a test knows where the pictures came from. */
    if (used) { fputc('.', used); fflush(used); }
    return OK;
}
static VAStatus no(void) { return VA_STATUS_ERROR_UNIMPLEMENTED; }

/* libva asks libdrm whether the file is a graphics chip. Loaded first, this one says that it is, about /dev/null too. */
int drmGetNodeTypeFromFd(int fd) { (void)fd; return 2; }

VAStatus __vaDriverInit_1_0(CTX) {
    if (is("crashstart", -1)) abort();
    if (is("hangstart", -1)) for (;;) pause();
    if (is("nostart", -1)) return VA_STATUS_ERROR_HW_BUSY;
    const char *known_path = getenv("FALSE_KNOWN");
    FILE *k = known_path ? fopen(known_path, "re") : NULL;
    if (k) { known_n = fread(known, sizeof *known, MOST, k); fclose(k); }
    /* Now, because seccomp blocks write opens after driver initialization. */
    if (known_path) known_out = fopen(known_path, "ae");
    if (getenv("FALSE_USED")) used = fopen(getenv("FALSE_USED"), "ae");
    /* Mirror real drivers (e.g. Mesa's cs_queue) that spawn a thread during vaInitialize. */
    if (getenv("FALSE_SECRET")) {
        pthread_t tid;
        if (pthread_create(&tid, NULL, init_thread_fn, NULL) == 0) {
            pthread_detach(tid);
            pthread_mutex_lock(&init_mu);
            while (!init_ready) pthread_cond_wait(&init_cv, &init_mu);
            pthread_mutex_unlock(&init_mu);
            init_started = 1;
        }
    }
    const char *raw_dir_path = getenv("FALSE_RAW");
    if (raw_dir_path) {
        DIR *d = opendir(raw_dir_path);
        for (struct dirent *e; d && raw_file_n < 16 && (e = readdir(d)); ) {
            size_t len = strlen(e->d_name);
            if (len < 5 || len >= sizeof raw_files[0].name || strcmp(e->d_name + len - 4, ".raw")) continue;
            int fd = openat(dirfd(d), e->d_name, O_RDONLY | O_CLOEXEC);
            if (fd < 0) continue;
            memcpy(raw_files[raw_file_n].name, e->d_name, len + 1);
            raw_files[raw_file_n].fd = fd;
            ++raw_file_n;
        }
        if (d) closedir(d);
    }
    c->version_major = 1; c->version_minor = 0;
    c->max_profiles = KINDS; c->max_entrypoints = 1; c->max_attributes = 8; c->max_image_formats = 2; c->max_subpic_formats = 1; c->max_display_attributes = 1;
    c->str_vendor = "Peebee's false driver, no chip";
    /* libva wants all of them to be there. */
    void **all = (void **)c->vtable;
    for (size_t i = 0; i < offsetof(struct VADriverVTable, reserved) / sizeof *all; ++i) all[i] = (void *)no;
    struct VADriverVTable *v = c->vtable;
    v->vaTerminate = terminate; v->vaQueryConfigProfiles = query_profiles; v->vaQueryConfigEntrypoints = query_entrypoints;
    v->vaGetConfigAttributes = config_attributes; v->vaCreateConfig = create_config; v->vaDestroyConfig = destroy_config; v->vaQueryConfigAttributes = query_config;
    v->vaCreateSurfaces = create_surfaces; v->vaCreateSurfaces2 = create_surfaces2; v->vaDestroySurfaces = destroy_surfaces; v->vaQuerySurfaceAttributes = surface_attributes;
    v->vaCreateContext = create_context; v->vaDestroyContext = destroy_context;
    v->vaCreateBuffer = create_buffer; v->vaBufferSetNumElements = set_elements; v->vaMapBuffer = map; v->vaUnmapBuffer = unmap; v->vaDestroyBuffer = destroy_buffer;
    v->vaBeginPicture = begin; v->vaRenderPicture = render; v->vaEndPicture = end; v->vaSyncSurface = sync_surface; v->vaQuerySurfaceStatus = surface_status;
    v->vaQueryImageFormats = image_formats; v->vaCreateImage = create_image; v->vaDeriveImage = derive; v->vaDestroyImage = destroy_image; v->vaSetImagePalette = palette; v->vaGetImage = get_image;
    return OK;
}
