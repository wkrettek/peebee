#pragma once
#include <math.h>
#include <stdbool.h>

typedef struct {
    double time, velocity;
    bool coasting;
} Glide;

// A touch that stops a moving list must not open the item under it.
static inline bool glideBegin(Glide *g, double now) {
    bool stop = g->coasting;
    *g = (Glide){ .time = now };
    return stop;
}

static inline void glideMove(Glide *g, double dy, double now) {
    double dt = now - g->time;
    if (dy == 0 || dt <= 0) return;
    double speed = dy / dt;
    // Smooth the last 30 ms, but follow a change of direction immediately.
    double weight = speed * g->velocity > 0 ? exp(-dt / 0.03) : 0;
    g->velocity = speed + weight * (g->velocity - speed);
    g->time = now;
}

static inline void glideRelease(Glide *g, double now) {
    double held = now - g->time;
    g->velocity = fmax(-8000, fmin(8000, g->velocity)) * fmax(0, 1 - held / 0.08);
    g->coasting = fabs(g->velocity) >= 40;
    g->time = now;
}

// UIKit's rate applies per millisecond. Integrate over the actual frame interval.
static inline double glideStep(Glide *g, double now, double rate) {
    if (!g->coasting || now <= g->time) return 0;
    double decay = 1000 * log(rate);
    double before = g->velocity;
    g->velocity *= exp(decay * (now - g->time));
    g->time = now;
    g->coasting = fabs(g->velocity) >= 12;
    return (g->velocity - before) / decay;
}
