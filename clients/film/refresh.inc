// When the screen refreshes, from X11's Present extension. Included by ui's wgpu_linux.c (see ui.patch).
//
// The server is asked now and then for the number of the last refresh and its moment. A row of answers gives the time
// between two refreshes. Without a real screen the server names the moment of its answer instead, which is up to a
// refresh late. So one answer alone counts for little: the rate is taken from the whole row, and the earliest count. The requests are written out here, because that saves everybody a library more.
//
// On Wayland nobody is asked yet, and pictures go when they are due.
#if __has_include(<xcb/xcbext.h>)
#include <sys/uio.h>
#include <xcb/xcb.h>
#include <xcb/xcbext.h>

typedef struct {
    xcb_connection_t    *x;
    uint32_t             window;
    xcb_special_event_t *mail;
    uint64_t asked_ns;             // when the server was asked last
    uint64_t ust0, msc0, ust, msc; // the first answer of a row and the latest: microseconds and number
    double   base, every;          // where the refresh `msc` lies by all of them, and how long it is to the next
} Refresh;
static Refresh the_refresh;
static xcb_extension_t refresh_present = { "Present", 0 };

static unsigned refresh_send(xcb_connection_t *x, uint8_t opcode, void *req, size_t len) {
    struct iovec v[4];
    memset(v, 0, sizeof v);
    v[2].iov_base = req; v[2].iov_len = len;
    const xcb_protocol_request_t r = { .count = 2, .ext = &refresh_present, .opcode = opcode, .isvoid = 1 };
    return xcb_send_request(x, 0, v + 2, &r);
}

static void refresh_forget(void) {
    Refresh *r = &the_refresh;
    if (r->mail) xcb_unregister_for_special_event(r->x, r->mail);
    memset(r, 0, sizeof *r);
}

/// Listens to the server's answers for this window.
static void refresh_window(void *display, uint32_t window) {
    refresh_forget();
    Refresh *r = &the_refresh;
    xcb_connection_t *x = display;
    const xcb_query_extension_reply_t *e = xcb_get_extension_data(x, &refresh_present);
    if (!e || !e->present) return;
    uint32_t mail = xcb_generate_id(x);
    r->mail = xcb_register_for_special_xge(x, &refresh_present, mail, NULL);
    if (!r->mail) return;
    struct { uint8_t major, minor; uint16_t len; uint32_t event, window, mask; } req = { .event = mail, .window = window, .mask = 2u /* complete */ };
    refresh_send(x, 3u /* select input */, &req, sizeof req);
    r->x = x; r->window = window;
}

static void refresh_heard(Refresh *r, uint64_t ust, uint64_t msc) {
    if (msc <= r->msc && ust >= r->ust && r->msc - msc < 2u) return; // nothing new
    uint64_t n = msc - r->msc;
    bool row = r->msc0 && msc > r->msc && ust > r->ust;
    // Another rate, or a server that counted something else for a while. A late answer or two aren't that.
    if (row && r->every > 0.0) {
        double off = (double)(ust - r->ust) - (double)n * r->every;
        row = (off < 0.0 ? -off : off) < r->every * 1.5 + 0.05 * (double)n * r->every;
    }
    if (!row) {
        r->ust0 = ust; r->msc0 = msc; r->base = (double)ust; r->every = 0.0;
    } else {
        r->every = (double)(ust - r->ust0) / (double)(msc - r->msc0);
        // An early one shows where the refresh really is. Late ones only pull it along slowly.
        double by_row = r->base + (double)n * r->every;
        r->base = (double)ust < by_row ? (double)ust : by_row + ((double)ust - by_row) * 0.05;
    }
    r->ust = ust; r->msc = msc;
}

/// A refresh and how long it is to the next, both in nanoseconds of the clock. False if nobody knows.
static bool refresh_grid(uint64_t now, uint64_t to[2]) {
    Refresh *r = &the_refresh;
    if (!r->mail) return false;
    xcb_generic_event_t *ev;
    while ((ev = xcb_poll_for_special_event(r->x, r->mail))) {
        // xcb puts four bytes of its own after the first 32.
        const uint8_t *b = (const uint8_t *)ev;
        uint32_t extra_words;
        uint16_t kind;
        memcpy(&extra_words, b + 4, 4);
        memcpy(&kind, b + 8, 2);
        // Only believed if it is the clock that we have, too.
        if (kind == 1u && extra_words >= 2u) {
            uint64_t ust, msc;
            memcpy(&ust, b + 24, 8);
            memcpy(&msc, b + 36, 8);
            uint64_t now_us = now / 1000u;
            if (ust < now_us + 100000u && (ust > UINT64_MAX - 5000000u || ust + 5000000u > now_us)) refresh_heard(r, ust, msc);
        }
        free(ev);
    }
    // A second's worth. Until then pictures go when they are due.
    bool known = r->msc0 && r->every > 0.0 && r->ust - r->ust0 >= 1000000u;
    if (now - r->asked_ns >= (known && r->ust - r->ust0 >= 10000000u ? 500000000u : 100000000u)) {
        struct { uint8_t major, minor; uint16_t len; uint32_t window, serial, pad; uint64_t target, divisor, remainder; } req = { .window = r->window };
        refresh_send(r->x, 2u /* notify msc */, &req, sizeof req);
        xcb_flush(r->x);
        r->asked_ns = now;
    }
    if (!known) return false;
    to[0] = (uint64_t)(r->base * 1000.0);
    to[1] = (uint64_t)(r->every * 1000.0);
    return true;
}
#else
static void refresh_window(void *display, uint32_t window) { (void)display; (void)window; }
static void refresh_forget(void) {}
static bool refresh_grid(uint64_t now, uint64_t to[2]) { (void)now; (void)to; return false; }
#endif

/// For screen.blood: 2 and both numbers, or 0.
uint64_t peebee_screen_grid(uint64_t *to, uint64_t room) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return to && room >= 2u && refresh_grid((uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec, to) ? 2u : 0u;
}
