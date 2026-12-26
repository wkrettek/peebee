// When the screen refreshes, from X11's Present extension. Included by ui's wgpu_linux.c (see ui.patch).
//
// The server is asked now and then for the number of the last refresh and its moment. Two answers give the time
// between two refreshes. The requests are written out here, because that saves everybody a library more.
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

/// Listens to the server's answers for this window.
static void refresh_window(void *display, uint32_t window) {
    Refresh *r = &the_refresh;
    memset(r, 0, sizeof *r);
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

static void refresh_forget(void) {
    Refresh *r = &the_refresh;
    if (r->mail) xcb_unregister_for_special_event(r->x, r->mail);
    memset(r, 0, sizeof *r);
}

static void refresh_heard(Refresh *r, uint64_t ust, uint64_t msc) {
    if (msc == r->msc && ust == r->ust) return;
    bool row = r->msc0 && msc > r->msc && ust > r->ust;
    if (row && r->msc - r->msc0 >= 8u) {
        // Another rate, or a server that counted something else for a while.
        double all = (double)(r->ust - r->ust0) / (double)(r->msc - r->msc0), this = (double)(ust - r->ust) / (double)(msc - r->msc);
        if (this > all * 1.02 || this < all * 0.98) row = false;
    }
    if (!row) { r->ust0 = ust; r->msc0 = msc; }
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
        uint16_t kind;
        uint64_t ust, msc;
        memcpy(&kind, b + 8, 2); memcpy(&ust, b + 24, 8); memcpy(&msc, b + 36, 8);
        // Only believed if it is the clock that we have, too.
        if (kind == 1u && ust < now / 1000u + 100000u && ust + 5000000u > now / 1000u) refresh_heard(r, ust, msc);
        free(ev);
    }
    bool known = r->msc0 && r->msc - r->msc0 >= 8u;
    if (now - r->asked_ns >= (known ? 500000000u : 100000000u)) {
        struct { uint8_t major, minor; uint16_t len; uint32_t window, serial, pad; uint64_t target, divisor, remainder; } req = { .window = r->window };
        refresh_send(r->x, 2u /* notify msc */, &req, sizeof req);
        xcb_flush(r->x);
        r->asked_ns = now;
    }
    if (!known) return false;
    to[0] = r->ust * 1000u;
    to[1] = (r->ust - r->ust0) * 1000u / (r->msc - r->msc0);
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
