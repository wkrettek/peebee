// The way to the computer's sound: libpulse, which reaches PipeWire and PulseAudio alike. It is loaded when a film
// starts, so the app runs without it too. One thread makes all of these calls, and none of them waits for longer than
// it says. What to play, and when, is decided in `ear.blood`.
//
// Only what is used is declared here, so that nobody needs libpulse's headers to build the app. Its interface has
// stayed the same since 2007.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <poll.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

typedef struct { int format; uint32_t rate; uint8_t channels; } Spec;
typedef struct { uint32_t maxlength, tlength, prebuf, minreq, fragsize; } Buffer;
typedef void (*Done)(void *stream, int ok, void *us);
enum { FLOAT32LE = 5, READY_CONTEXT = 4, READY_STREAM = 2, ADJUST_LATENCY = 0x2000 };
enum { RATE = 48000, FRAME = 8 };
#define NEVER UINT32_MAX

#define CALLS(X) \
    X(void *, mainloop_new, (void)) X(void, mainloop_free, (void *)) X(void *, mainloop_get_api, (void *)) \
    X(int, mainloop_prepare, (void *, int)) X(int, mainloop_poll, (void *)) X(int, mainloop_dispatch, (void *)) \
    X(void, mainloop_set_poll_func, (void *, int (*)(struct pollfd *, unsigned long, int, void *), void *)) \
    X(void *, context_new, (void *, const char *)) X(int, context_connect, (void *, const char *, int, const void *)) \
    X(int, context_get_state, (const void *)) X(void, context_disconnect, (void *)) X(void, context_unref, (void *)) \
    X(void *, stream_new, (void *, const char *, const Spec *, const void *)) \
    X(int, stream_connect_playback, (void *, const char *, const Buffer *, int, const void *, void *)) \
    X(int, stream_get_state, (const void *)) X(int, stream_disconnect, (void *)) X(void, stream_unref, (void *)) \
    X(size_t, stream_writable_size, (const void *)) \
    X(int, stream_write, (void *, const void *, size_t, void (*)(void *), int64_t, int)) \
    X(void *, stream_cork, (void *, int, Done, void *)) X(void *, stream_flush, (void *, Done, void *)) \
    X(void *, stream_update_timing_info, (void *, Done, void *)) X(int, stream_get_latency, (void *, uint64_t *, int *)) \
    X(void, operation_unref, (void *))

typedef struct {
    void *lib, *loop, *context, *stream;
    int bell, corked;
    int64_t since;               // When we began to wait for the sound server.
    int64_t written;             // Frames since the stream began.
    int64_t heard, heard_at;     // This frame was heard at this time. Not known if `heard_at` is 0.
    int64_t asked;               // When we last asked for that, or 0 if the answer is here.
    int64_t next;                // When to ask again.
    int64_t eager;               // Until then it is asked more often.
    int turns;                   // Flushes that aren't done yet. Until then the answer means nothing.
#define X(r, name, args) r (*name) args;
    CALLS(X)
#undef X
} Ear;

static int64_t now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000000000LL + t.tv_nsec; }

// Waits for the sound server or for our own bell, whichever comes first.
static int listen_too(struct pollfd *f, unsigned long n, int ms, void *us) {
    Ear *e = us;
    struct pollfd all[16];
    if (n > 15) return poll(f, n, ms < 0 || ms > 20 ? 20 : ms);
    memcpy(all, f, n * sizeof *f);
    all[n] = (struct pollfd){ .fd = e->bell, .events = POLLIN };
    int r = poll(all, n + 1, ms);
    if (r <= 0) return r;
    for (unsigned long i = 0; i < n; i++) f[i].revents = all[i].revents;
    if (!all[n].revents) return r;
    char rung[64];
    while (read(e->bell, rung, sizeof rung) == sizeof rung) {}
    return r - 1;
}

static void let_go(Ear *e, void *operation) { if (operation) e->operation_unref(operation); }

static void timed(void *stream, int ok, void *us) {
    Ear *e = us;
    e->asked = 0;
    uint64_t usec; int before;
    if (!ok || e->turns || e->stream_get_latency(stream, &usec, &before) < 0) return;
    int64_t ahead = (int64_t)(usec * (RATE / 1000) / 1000);
    e->heard = e->written - (before ? -ahead : ahead);
    e->heard_at = now();
}

static void flushed(void *stream, int ok, void *us) { (void)stream; (void)ok; Ear *e = us; e->turns--; e->next = 0; }

void *peebee_ear_open(int32_t bell) {
    Ear *e = calloc(1, sizeof *e);
    if (!e) return 0;
    e->bell = bell;
    // NODELETE: libpulse leaves things behind in its threads' memory.
    e->lib = dlopen("libpulse.so.0", RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE);
    if (!e->lib) { free(e); return 0; }
#define X(r, name, args) if (!(e->name = (r (*) args)dlsym(e->lib, "pa_" #name))) { dlclose(e->lib); free(e); return 0; }
    CALLS(X)
#undef X
    e->since = now();
    if ((e->loop = e->mainloop_new())) {
        e->mainloop_set_poll_func(e->loop, listen_too, e);
        e->context = e->context_new(e->mainloop_get_api(e->loop), "Peebee");
        if (e->context) e->context_connect(e->context, 0, 0, 0);
    }
    return e;
}

static int begin(Ear *e) {
    Spec spec = { FLOAT32LE, RATE, 2 };
    // Ready from the first moment (`prebuf` 0): silence is sound too, and when it stops is ours to say.
    Buffer b = { NEVER, RATE / 10 * FRAME, 0, RATE / 100 * FRAME, NEVER };
    e->stream = e->stream_new(e->context, "Peebee", &spec, 0);
    return e->stream && e->stream_connect_playback(e->stream, 0, &b, ADJUST_LATENCY, 0, 0) == 0;
}

// Runs for up to `wait_us`, or for as long as it takes if that is -1 and it is held, or until the bell rings, something is due or there is room for `least` frames. `out` is
// the room in frames, the next frame to be written, a frame, and when that one was heard, or 0 if that isn't known.
// Answers 1 once it plays, 0 as long as it isn't ready, and -1 if there is no sound any more.
int32_t peebee_ear_step(void *ear, int64_t wait_us, int64_t least, int64_t *out, size_t n) {
    Ear *e = ear;
    if (n < 4 || !e->loop || !e->context) return -1;
    int64_t t = now();
    int ready = e->stream && e->stream_get_state(e->stream) == READY_STREAM;
    if (ready && !e->corked && !e->asked && t >= e->next && !e->turns) {
        e->asked = t;
        e->next = t + (t < e->eager ? 20000000 : 100000000);
        let_go(e, e->stream_update_timing_info(e->stream, timed, e));
    }
    size_t room = ready ? e->stream_writable_size(e->stream) : 0;
    if (ready && room != (size_t)-1 && (int64_t)(room / FRAME) >= least) wait_us = 0;
    if (ready && !e->corked && e->next > t && wait_us >= 0 && (e->next - t) / 1000 < wait_us) wait_us = (e->next - t) / 1000 + 1;
    if (wait_us > 1000000) wait_us = 1000000;
    if (wait_us < 0 && !(ready && e->corked && !e->asked && !e->turns)) wait_us = 100000;
    if (e->mainloop_prepare(e->loop, (int)wait_us) < 0 || e->mainloop_poll(e->loop) < 0 || e->mainloop_dispatch(e->loop) < 0) return -1;
    int c = e->context_get_state(e->context);
    if (c > READY_CONTEXT) return -1;
    if (c == READY_CONTEXT && !e->stream && !begin(e)) return -1;
    int s = e->stream ? e->stream_get_state(e->stream) : 0;
    if (s > READY_STREAM) return -1;
    t = now();
    // A sound server that has stopped answering is as good as none.
    if (s < READY_STREAM) return t - e->since > 2000000000 ? -1 : 0;
    if (!ready) { e->eager = t + 1000000000; e->next = 0; }
    if (e->asked && t - e->asked > 2000000000) return -1;
    room = e->stream_writable_size(e->stream);
    out[0] = room == (size_t)-1 ? 0 : (int64_t)(room / FRAME);
    out[1] = e->written;
    out[2] = e->heard;
    out[3] = e->turns ? 0 : e->heard_at;
    return 1;
}

int32_t peebee_ear_write(void *ear, const float *sound, size_t n) {
    Ear *e = ear;
    if (e->stream_write(e->stream, sound, n * sizeof *sound, 0, 0, 0) < 0) return -1;
    e->written += (int64_t)(n / 2);
    return 0;
}

// Without a sound server: waits for our own bell, but not for longer than `ms`.
void peebee_ear_nap(int32_t bell, int32_t ms) {
    struct pollfd f = { .fd = bell, .events = POLLIN };
    char rung[64];
    if (poll(&f, 1, ms) > 0) while (read(bell, rung, sizeof rung) == sizeof rung) {}
}

static void ask_again(Ear *e) { e->heard_at = 0; e->next = 0; e->eager = now() + 1000000000; }

void peebee_ear_hold(void *ear, int32_t on) {
    Ear *e = ear;
    if (!e->stream || e->corked == on) return;
    e->corked = on;
    let_go(e, e->stream_cork(e->stream, on, 0, 0));
    ask_again(e);
}

// Forgets what was written and not heard yet.
void peebee_ear_flush(void *ear) {
    Ear *e = ear;
    if (!e->stream) return;
    void *o = e->stream_flush(e->stream, flushed, e);
    if (o) e->turns++;
    let_go(e, o);
    ask_again(e);
}

void peebee_ear_close(void *ear) {
    Ear *e = ear;
    if (e->stream) { e->stream_disconnect(e->stream); e->stream_unref(e->stream); }
    if (e->context) { e->context_disconnect(e->context); e->context_unref(e->context); }
    if (e->loop) e->mainloop_free(e->loop);
    dlclose(e->lib);
    free(e);
}
