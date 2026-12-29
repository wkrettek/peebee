// The way to the computer's sound: libpulse, which reaches PipeWire and PulseAudio alike. It is loaded when a film
// starts, so the app runs without it too. One thread makes all of these calls, and none of them waits for longer than
// it says. What to play, and when, is decided in `ear.blood`.
//
// Only what is used is declared here, so that nobody needs libpulse's headers to build the app. Its interface has
// stayed the same since 2007.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
#include "way.h"

typedef struct { int format; uint32_t rate; uint8_t channels; } Spec;
typedef struct { uint32_t maxlength, tlength, prebuf, minreq, fragsize; } Buffer;
// The parts of `pa_timing_info` up to what we read.
typedef struct { struct timeval at; int same_clock; uint64_t sink, source, way; int playing, written_bad; int64_t written; int read_bad; int64_t read; } Timing;
typedef void (*Done)(void *stream, int ok, void *us);
enum { FLOAT32LE = 5, READY_CONTEXT = 4, READY_STREAM = 2, ADJUST_LATENCY = 0x2000 };
enum { RATE = 48000, FRAME = 8, PAST = 24000 };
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
    X(void *, stream_cork, (void *, int, Done, void *)) \
    X(void *, stream_update_timing_info, (void *, Done, void *)) X(int, stream_get_latency, (void *, uint64_t *, int *)) \
    X(const Timing *, stream_get_timing_info, (void *)) X(void, operation_unref, (void *))

typedef struct {
    const Way *way;
    void *lib, *loop, *context, *stream;
    int bell, corked;
    int64_t since;               // When we began to wait for the sound server.
    int64_t written;             // Frames since the stream began.
    int64_t heard, heard_at;     // This frame was heard at this time. Not known if `heard_at` is 0.
    int64_t taken;               // The sound server had taken all before this frame then.
    // It takes them in blocks, of 5 ms or of 40, and doesn't say so. `least` is how far it was at least, as frames
    // ahead of our clock, `most` is that at most, `before` is what `least` was in the round of looks before this one,
    // and `block` is the most that it takes at once.
    int64_t least, most, before, block;
    int looks;                   // How often we looked for those.
    int64_t back;                // The next write goes over this many frames that were written already.
    // A server that has just begun may stand still for a second and doesn't say so. Its word counts once it moves:
    // `seen` was heard at `seen_at`.
    int64_t seen, seen_at, held_at;
    int moves;
    int64_t asked;               // When we last asked for that, or 0 if the answer is here.
    int64_t next;                // When to ask again.
    int64_t eager;               // Until then it is asked more often.
    float past[PAST * 2];        // The last half second that was written. Frame n lies at n % PAST.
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
    for (;;) {
        ssize_t got = read(e->bell, rung, sizeof rung);
        if (got < 0 && errno == EINTR) continue;
        if (got < (ssize_t)sizeof rung) break;
    }
    return r - 1;
}

static int64_t frames(int64_t ns) { return ns / 1000 * (RATE / 1000) / 1000; }

// The first frame that the sound server surely hasn't taken yet, and won't have in the next 5 ms.
static int64_t still_ours(Ear *e) { return frames(now()) + (e->before < e->least ? e->before : e->least) + e->block + RATE / 200; }

static void look(Ear *e) {
    int64_t ahead = e->taken - frames(e->heard_at);
    if (!e->looks || ahead < e->least) e->least = ahead;
    if (!e->looks || ahead > e->most) e->most = ahead;
    // 25 looks at any moment are enough to have seen nearly all of a block. Then a new round, because no two clocks
    // go equally fast.
    int64_t block = (e->most - e->least) * 11 / 10 + RATE / 500;
    if (block > e->block) e->block = block;
    if (++e->looks < 25) return;
    // PipeWire changes it whenever another program comes or goes, so it is believed at once if it grows, and slowly if
    // it shrinks.
    e->block -= (e->block - block) / 4;
    e->before = e->least;
    e->looks = 0;
}

static void let_go(Ear *e, void *operation) { if (operation) e->operation_unref(operation); }

static void timed(void *stream, int ok, void *us) {
    Ear *e = us;
    e->asked = 0;
    uint64_t usec; int before;
    if (!ok || e->stream_get_latency(stream, &usec, &before) < 0) return;
    int64_t ahead = (int64_t)(usec * (RATE / 1000) / 1000);
    const Timing *i = e->stream_get_timing_info(stream);
    if (!i) return;
    int64_t end = e->written + e->back;
    e->heard = end - (before ? -ahead : ahead);
    e->taken = end - (i->written - i->read) / FRAME;
    e->heard_at = now();
    if (e->moves) { look(e); return; }
    int64_t since = e->heard_at - e->seen_at;
    if (e->seen_at && since < 20000000) return;
    e->moves = e->seen_at && e->heard - e->seen >= frames(since) / 2;
    // Blocks of 21 ms move at least once in 45.
    if (e->seen_at && !e->moves && since < 45000000) return;
    e->seen = e->heard;
    e->seen_at = e->heard_at;
    // While it stands still our clock runs away from it, and that would count as an enormous block.
    if (e->moves) look(e);
}

static const Way PULSE;
static void end(void *ear);

void *peebee_ear_open(int32_t bell) {
    Ear *e = calloc(1, sizeof *e);
    if (!e) return 0;
    e->way = &PULSE;
    e->bell = bell;
    e->block = RATE / 1000 * 40; // Until we know better.
    e->before = INT64_MAX;
    // NODELETE: libpulse leaves things behind in its threads' memory.
    e->lib = dlopen("libpulse.so.0", RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE);
    if (!e->lib) { free(e); return 0; }
#define X(r, name, args) if (!(e->name = (r (*) args)dlsym(e->lib, "pa_" #name))) { dlclose(e->lib); free(e); return 0; }
    CALLS(X)
#undef X
    e->since = now();
    e->loop = e->mainloop_new();
    if (!e->loop) { end(e); return 0; }
    e->mainloop_set_poll_func(e->loop, listen_too, e);
    e->context = e->context_new(e->mainloop_get_api(e->loop), "Peebee");
    if (!e->context || e->context_connect(e->context, 0, 0, 0) < 0) { end(e); return 0; }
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
// the room in frames, the next frame to be written, a frame, and when that one was heard, or 0 if that isn't known,
// and which frame the sound server was to take next then.
// Answers 1 once it plays, 0 as long as it isn't ready, and -1 if there is no sound any more.
static int32_t step(void *ear, int64_t wait_us, int64_t least, int64_t *out, size_t n) {
    Ear *e = ear;
    if (n < 5 || !e->loop || !e->context || e->context_get_state(e->context) > READY_CONTEXT) return -1;
    int64_t t = now();
    int ready = e->stream && e->stream_get_state(e->stream) == READY_STREAM;
    if (ready && !e->corked && !e->asked && t >= e->next) {
        e->asked = t;
        e->next = t + (!e->moves ? 10000000 : t < e->eager ? 20000000 : 100000000);
        let_go(e, e->stream_update_timing_info(e->stream, timed, e));
    }
    size_t room = ready ? e->stream_writable_size(e->stream) : 0;
    if (ready && room != (size_t)-1 && (int64_t)(room / FRAME) >= least) wait_us = 0;
    if (ready && !e->corked && e->next > t && wait_us >= 0 && (e->next - t) / 1000 < wait_us) wait_us = (e->next - t) / 1000 + 1;
    if (wait_us > 1000000) wait_us = 1000000;
    if (wait_us < 0 && !(ready && e->corked && !e->asked)) wait_us = 100000;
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
    out[0] = (room == (size_t)-1 ? 0 : (int64_t)(room / FRAME)) + e->back;
    // There should always be something that can still be faded out, also where the server asks for less. It may be 40 ms
    // until we are here again.
    int64_t more = e->moves && e->heard_at ? still_ours(e) + RATE / 20 - e->written : 0;
    if (more > out[0]) out[0] = more;
    out[1] = e->written;
    out[2] = e->heard;
    out[3] = e->moves ? e->heard_at : 0;
    out[4] = e->moves && e->heard_at ? e->taken : 0;
    return 1;
}

static int32_t give(void *ear, const float *sound, size_t n) {
    Ear *e = ear;
    size_t frames = n / 2;
    if (e->stream_write(e->stream, sound, frames * FRAME, 0, -e->back * FRAME, 0) < 0) return -1;
    e->back = 0;
    if (frames > 0) {
        size_t keep = frames > PAST ? PAST : frames;
        const float *src = sound + (frames - keep) * 2;
        size_t at = (size_t)((e->written + (int64_t)(frames - keep)) % PAST);
        size_t first = keep < (size_t)PAST - at ? keep : (size_t)PAST - at;
        memcpy(&e->past[at * 2], src, first * FRAME);
        if (keep > first) memcpy(e->past, src + first * 2, (keep - first) * FRAME);
        e->written += (int64_t)frames;
    }
    return 0;
}

// Goes back to the first frame that surely isn't on its way to the ears yet. The next write goes over what lies there.
// `old` gets what that was, so that it can be faded out. Answers how many frames that is. If it is less than 0, so many
// frames are missing up to there.
static int64_t back(void *ear, float *old, size_t n) {
    Ear *e = ear;
    if (!e->heard_at) { memset(old, 0, n * sizeof *old); return 0; }
    int64_t back = e->written - still_ours(e);
    if (back < 0) return back;
    if (back > e->written) back = e->written;
    if (back > PAST) back = PAST;
    for (size_t i = 0; i + 1 < n; i += 2) {
        int64_t f = e->written - back + (int64_t)(i / 2);
        if (f < e->written) memcpy(&old[i], &e->past[f % PAST * 2], FRAME); else old[i] = old[i + 1] = 0;
    }
    e->back += back;
    e->written -= back;
    return back;
}

static void ask_again(Ear *e) { e->looks = 0; e->before = INT64_MAX; e->heard_at = 0; e->next = 0; e->eager = now() + 1000000000; }

static void hold(void *ear, int32_t on) {
    Ear *e = ear;
    if (!e->stream || e->corked == on) return;
    e->corked = on;
    // After some seconds speakers go to sleep, and wake as if they were new.
    if (on) e->held_at = now(); else if (now() - e->held_at > 3000000000) e->moves = 0, e->seen_at = 0;
    let_go(e, e->stream_cork(e->stream, on, 0, 0));
    ask_again(e);
}

// The frame that is being heard, or -1 if that isn't known.
static int64_t heard(void *ear) {
    Ear *e = ear;
    return e->heard_at ? e->heard + (now() - e->heard_at) / 1000000 * (RATE / 1000) : -1;
}

static void end(void *ear) {
    Ear *e = ear;
    if (e->stream) { e->stream_disconnect(e->stream); e->stream_unref(e->stream); }
    if (e->context) { e->context_disconnect(e->context); e->context_unref(e->context); }
    if (e->loop) e->mainloop_free(e->loop);
    dlclose(e->lib);
    free(e);
}

static const Way PULSE = { step, give, back, heard, hold, end };
