// The way to the sound card itself, for computers without a sound server. ALSA is loaded only when it is needed.
//
// What a card has was given away: many can't take it back. So it gets only the next 40 ms, and the rest waits here,
// where it can still be changed. `pulse.c` says what each call does.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <poll.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include "way.h"

// Only what is used is declared here. ALSA's interface has stayed the same since 2002.
enum { NONBLOCK = 1, FLOAT32LE = 14, INTERLEAVED = 3 };
enum { RATE = 48000, FRAME = 8, KEPT = 24000, CARD = RATE / 25, ROOM = RATE / 10 };
#define CALLS(X) \
    X(int, pcm_open, (void **, const char *, int, int)) X(int, pcm_close, (void *)) \
    X(int, pcm_set_params, (void *, int, int, unsigned, unsigned, int, unsigned)) \
    X(int, pcm_prepare, (void *)) X(int, pcm_start, (void *)) X(int, pcm_drop, (void *)) \
    X(int, pcm_avail_delay, (void *, long *, long *)) X(long, pcm_writei, (void *, const void *, unsigned long)) \
    X(int, lib_error_set_handler, (void (*)(const char *, int, const char *, int, const char *, ...)))

typedef struct {
    const Way *way;
    void *lib, *pcm;
    int bell, held, runs;
    int lost;                    // It ran dry, so what waits here belongs to a moment that is over.
    int64_t written, given;      // Frames since the beginning, and how many of them the card has.
    int64_t began;               // The first frame since the card runs.
    int64_t lasts;               // Until this time the card has something to play. Not known if 0.
    int64_t heard, heard_at;     // This frame was heard at this time. Not known if `heard_at` is 0.
    float kept[KEPT * 2];        // Frame n lies at n % KEPT.
#define X(r, name, args) r (*name) args;
    CALLS(X)
#undef X
} Ear;

static int64_t now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000000000LL + t.tv_nsec; }
static int64_t least_of(int64_t a, int64_t b) { return a < b ? a : b; }
// It would write to the terminal of whoever started the app.
static void quiet(const char *file, int line, const char *function, int err, const char *what, ...) { (void)file; (void)line; (void)function; (void)err; (void)what; }

// It ran dry. That is no reason to give up, but it begins anew.
static int again(Ear *e) {
    e->runs = 0;
    e->heard_at = 0;
    e->lost = 1;
    e->pcm_drop(e->pcm);
    return e->pcm_prepare(e->pcm);
}

// Gives the card what it should have by now, and looks where it is. Less than 0 if there is no card any more.
static int feed(Ear *e) {
    long room = CARD, ahead = 0;
    if (e->runs) {
        // Not every way behind ALSA says that it ran dry, but the clock does.
        int dry = e->lasts && now() > e->lasts, r;
        if (dry) r = -EPIPE;
        else { do { r = e->pcm_avail_delay(e->pcm, &room, &ahead); } while (r == -EINTR); }
        if (r == -EPIPE) { if (again(e) < 0) return -1; room = CARD; ahead = 0; }
        else if (r < 0) return -1;
        else {
            e->heard = e->given - ahead;
            // Its word counts once it moves.
            if (e->heard > e->began) e->heard_at = now();
            e->lasts = e->heard_at ? e->heard_at + ahead * 1000000 / (RATE / 1000) : 0;
        }
    }
    int64_t n = least_of(least_of(e->written - e->given, CARD - ahead), room);
    while (n > 0) {
        int64_t at = e->given % KEPT;
        long some;
        do { some = e->pcm_writei(e->pcm, &e->kept[at * 2], (unsigned long)least_of(n, KEPT - at)); } while (some == -EINTR);
        if (some == -EAGAIN || some == 0) break;
        if (some == -EPIPE) return again(e);
        if (some < 0) return -1;
        if (!e->runs) { e->began = e->given; e->lasts = 0; }
        e->given += some;
        if (e->lasts) e->lasts += some * 1000000 / (RATE / 1000);
        n -= some;
        if (!e->runs) { if (e->pcm_start(e->pcm) < 0) return -1; e->runs = 1; }
    }
    return 0;
}

static int32_t step(void *ear, int64_t wait_us, int64_t least, int64_t *out, size_t n) {
    Ear *e = ear;
    int64_t until = now() + wait_us * 1000;
    if (n < 5) return -1;
    for (int rung = 0;;) {
        if (!e->held && feed(e) < 0) return -1;
        int64_t left = until - now();
        if (rung || (!e->held && ROOM - (e->written - e->given) >= least) || (wait_us >= 0 && left <= 0)) break;
        // A quarter of what the card has, so that it never runs dry. One that rests waits for the bell alone.
        int ms = e->held ? (wait_us < 0 ? -1 : (int)(least_of(left, 1000000000) / 1000000) + 1) : 10;
        struct pollfd f = { .fd = e->bell, .events = POLLIN };
        char some[64];
        int pr;
        do { pr = poll(&f, 1, ms); } while (pr < 0 && errno == EINTR);
        if ((rung = pr > 0)) {
            for (;;) {
                ssize_t got = read(e->bell, some, sizeof some);
                if (got < 0 && errno == EINTR) continue;
                if (got < (ssize_t)sizeof some) break;
            }
        }
    }
    out[0] = ROOM - (e->written - e->given);
    out[1] = e->written;
    out[2] = e->heard;
    out[3] = e->heard_at;
    out[4] = e->lost ? e->written + 1 : e->given;
    return 1;
}

static int32_t give(void *ear, const float *sound, size_t n) {
    Ear *e = ear;
    size_t frames = n / 2;
    if ((int64_t)frames > KEPT - (e->written - e->given)) return -1;
    if (frames > 0) {
        size_t at = (size_t)(e->written % KEPT);
        size_t first = frames < (size_t)KEPT - at ? frames : (size_t)KEPT - at;
        memcpy(&e->kept[at * 2], sound, first * FRAME);
        if (frames > first) memcpy(e->kept, sound + first * 2, (frames - first) * FRAME);
        e->written += (int64_t)frames;
    }
    return 0;
}

static int64_t back(void *ear, float *old, size_t n) {
    Ear *e = ear;
    int64_t back = e->written - e->given;
    memset(old, 0, n * sizeof *old);
    // What the card never got to play must not be faded out.
    for (size_t i = 0; !e->lost && i + 1 < n && (int64_t)(i / 2) < back; i += 2) memcpy(&old[i], &e->kept[(e->given + (int64_t)(i / 2)) % KEPT * 2], FRAME);
    e->written = e->given;
    e->lost = 0;
    return back;
}

static void hold(void *ear, int32_t on) {
    Ear *e = ear;
    if (e->held == on) return;
    e->held = on;
    e->runs = 0;
    e->heard_at = 0;
    // Only silence is left in it.
    if (on) { e->pcm_drop(e->pcm); e->given = e->written; } else e->pcm_prepare(e->pcm);
}

static int64_t heard(void *ear) {
    Ear *e = ear;
    return e->heard_at ? e->heard + (now() - e->heard_at) / 1000000 * (RATE / 1000) : -1;
}

static void end(void *ear) {
    Ear *e = ear;
    e->pcm_drop(e->pcm);
    e->pcm_close(e->pcm);
    dlclose(e->lib);
    free(e);
}

static const Way ALSA = { step, give, back, heard, hold, end };

void *peebee_ear_card(int32_t bell) {
    Ear *e = calloc(1, sizeof *e);
    if (!e) return 0;
    e->way = &ALSA;
    e->bell = bell;
    e->lib = dlopen("libasound.so.2", RTLD_NOW | RTLD_LOCAL | RTLD_NODELETE);
    if (!e->lib) { free(e); return 0; }
#define X(r, name, args) if (!(e->name = (r (*) args)dlsym(e->lib, "snd_" #name))) { dlclose(e->lib); free(e); return 0; }
    CALLS(X)
#undef X
    e->lib_error_set_handler(quiet);
    if (e->pcm_open(&e->pcm, "default", 0, NONBLOCK) < 0) { dlclose(e->lib); free(e); return 0; }
    // A direct card may reject float samples. Ask ALSA to convert them
    // only when the default PCM can't take our format as it is.
    if (e->pcm_set_params(e->pcm, FLOAT32LE, INTERLEAVED, 2, RATE, 1, 100000) < 0) {
        e->pcm_close(e->pcm);
        if (e->pcm_open(&e->pcm, "plug:default", 0, NONBLOCK) < 0) {
            dlclose(e->lib);
            free(e);
            return 0;
        }
        if (e->pcm_set_params(e->pcm, FLOAT32LE, INTERLEAVED, 2, RATE, 1, 100000) < 0) { end(e); return 0; }
    }
    return e;
}

// From here on for both ways.
#define WAY(ear) (*(const Way **)(ear))
int32_t peebee_ear_step(void *ear, int64_t wait_us, int64_t least, int64_t *out, size_t n) { return WAY(ear)->step(ear, wait_us, least, out, n); }
int32_t peebee_ear_write(void *ear, const float *sound, size_t n) { return WAY(ear)->write(ear, sound, n); }
int64_t peebee_ear_back(void *ear, float *old, size_t n) { return WAY(ear)->back(ear, old, n); }
int64_t peebee_ear_heard(void *ear) { return WAY(ear)->heard(ear); }
void peebee_ear_hold(void *ear, int32_t on) { WAY(ear)->hold(ear, on); }
void peebee_ear_close(void *ear) { WAY(ear)->close(ear); }

// Without any sound: waits for our own bell, but not for longer than `ms`.
void peebee_ear_nap(int32_t bell, int32_t ms) {
    struct pollfd f = { .fd = bell, .events = POLLIN };
    char rung[64];
    int pr;
    do { pr = poll(&f, 1, ms); } while (pr < 0 && errno == EINTR);
    if (pr > 0) {
        for (;;) {
            ssize_t got = read(bell, rung, sizeof rung);
            if (got < 0 && errno == EINTR) continue;
            if (got < (ssize_t)sizeof rung) break;
        }
    }
}
