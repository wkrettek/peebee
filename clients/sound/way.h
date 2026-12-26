// A way to the speakers: a sound server (pulse.c), or the sound card itself (alsa.c). Each keeps one of these in front.
#include <stddef.h>
#include <stdint.h>

typedef struct {
    int32_t (*step)(void *ear, int64_t wait_us, int64_t least, int64_t *out, size_t n);
    int32_t (*write)(void *ear, const float *sound, size_t n);
    int64_t (*back)(void *ear, float *old, size_t n);
    int64_t (*heard)(void *ear);
    void (*hold)(void *ear, int32_t on);
    void (*close)(void *ear);
} Way;
