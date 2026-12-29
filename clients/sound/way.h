// A way to the speakers: a sound server (pulse.c), or the sound card itself (alsa.c). Each keeps one of these in front.
#include <errno.h>
#include <poll.h>
#include <stddef.h>
#include <stdint.h>
#include <time.h>
#include <unistd.h>

typedef struct {
    int32_t (*step)(void *ear, int64_t wait_us, int64_t least, int64_t *out, size_t n);
    int32_t (*write)(void *ear, const float *sound, size_t n);
    int64_t (*back)(void *ear, float *old, size_t n);
    int64_t (*heard)(void *ear);
    void (*hold)(void *ear, int32_t on);
    void (*close)(void *ear);
} Way;

static inline int64_t now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000000000LL + t.tv_nsec; }

// Takes the bytes out of the bell, so that it can ring again.
static inline void hush(int bell) {
    char rung[64];
    for (;;) {
        ssize_t got = read(bell, rung, sizeof rung);
        if (got < 0 && errno == EINTR) continue;
        if (got < (ssize_t)sizeof rung) return;
    }
}
