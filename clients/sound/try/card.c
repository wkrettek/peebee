// Sends a short signal through the default ALSA PCM without using a sound server.
#include "../way.h"
#include <stdio.h>

void *peebee_ear_card(int32_t bell);
int32_t peebee_ear_step(void *, int64_t, int64_t, int64_t *, size_t);
int32_t peebee_ear_write(void *, const float *, size_t);
void peebee_ear_close(void *);

int main(void) {
    void *card = peebee_ear_card(-1);
    if (!card) { fputs("cannot open the default ALSA PCM\n", stderr); return 1; }
    float samples[3840];
    for (size_t i = 0; i < 3840; i++) samples[i] = 0.25f;
    int64_t state[5];
    int ok = peebee_ear_write(card, samples, 3840) == 0 &&
             peebee_ear_step(card, 0, 0, state, 5) == 1 && state[4] == 1920;
    peebee_ear_close(card);
    return ok ? 0 : 1;
}
