// The film's own way to the screen, included by ui's wgpu_linux.c (see ui.patch).
//
// The film is drawn first, over the whole window, and the controls over it. It never goes through ui's
// images: those are kept in linear light and blended, which a film doesn't need. There are two ways:
//   with a graphics chip   the three planes are textures, and a shader makes the colours
//   without one            the processor makes them, and they are copied into the window's buffer. Painting
//                          two million points in software takes 30 to 60 ms, copying them 3
// Both work from the same copy of the picture: upright, 8 bits, one plane for each of Y, U and V.
//
// Everything here runs on the window's thread.

/// Must match `ScreenPicture` in screen.blood.
typedef struct {
    uint32_t offset[3], stride[3]; // of each plane, in bytes. NV12 has two.
    uint32_t w, h;
    uint32_t shape;                // 0 I420, 1 NV12, 2 I422, 3 I444
    uint32_t bits;                 // 8, or 9 to 16 in the lower bits of two bytes
    uint32_t matrix;               // 0 BT.601, 1 BT.709, 2 BT.2020
    uint32_t full;                 // 1 if black is 0 and not 16
    uint32_t turn;                 // quarters clockwise to turn it before it is shown
    uint32_t shown_w, shown_h;     // its shape on the screen, once it is turned
    uint32_t field;                // 0 one picture, or two halves of alternate rows: 1 the first has row 0, 2 row 1
} ScreenPicture;
_Static_assert(sizeof(ScreenPicture) == 64, "screen.blood counts on this");

typedef struct {
    uint8_t *yuv;                  // the three planes, one after the other, without gaps
    size_t   yuv_cap;
    uint32_t w, h, cw, ch;         // of the brightness, and of the colours
    float shift_x, shift_y;        // where to sample the colours, in their own grid
    uint32_t shown_w, shown_h;
    int32_t  mat[6];               // y, r-v, g-u, g-v, b-u in 1/8192, and what black is
    bool     here;                 // there is a film
    // Without a chip: the window as it goes out.
    uint8_t *out;
    size_t   out_cap;
    uint32_t out_w, out_h;
    bool     made;
    // With one.
    WGPURenderPipeline  pso;
    WGPUBindGroupLayout bgl;
    WGPUSampler         sampler;
    WGPUBuffer          uni;
    WGPUTexture         tex[3][3];
    WGPUBindGroup       group[3];
    uint32_t tex_w, tex_h, tex_cw, tex_ch, at;
    bool     sent;
    bool     no_chip, may_copy, asked;
    char     driver[100];         // Its name, for a report.
    uint64_t id;                   // the picture's number
    uint64_t shown, shown_ns;      // the last one that went out, and when
} Screen;

// --- the copy -----------------------------------------------------------------------------------
/// One row of a plane as 8 bits. `step` is how many samples lie between two that belong to it. More than 8 bits
/// are rounded with a pattern, so that a sky doesn't fall into bands.
static void screen_row(uint8_t *restrict to, const uint8_t *restrict from, uint32_t n, uint32_t step, uint32_t bits, uint32_t y) {
    if (bits == 8u) {
        if (step == 1u) { memcpy(to, from, n); return; }
        for (uint32_t i = 0; i < n; i++) to[i] = from[i * 2u];
        return;
    }
    static const uint8_t bayer[4][4] = { { 0, 8, 2, 10 }, { 12, 4, 14, 6 }, { 3, 11, 1, 9 }, { 15, 7, 13, 5 } };
    uint32_t down = bits - 8u;
    uint32_t most = (1u << bits) - 1u;
    for (uint32_t i = 0; i < n; i++) {
        uint16_t v;
        memcpy(&v, from + (size_t)i * step * 2u, 2);
        uint32_t s = v > most ? most : v;
        s = (s + ((((uint32_t)bayer[y & 3u][i & 3u] * 2u + 1u) << down) >> 5)) >> down;
        to[i] = (uint8_t)(s > 255u ? 255u : s);
    }
}

/// A plane of `w` by `h`, turned by `turn` quarters, without gaps.
static void screen_plane(uint8_t *restrict to, const uint8_t *restrict from, uint32_t stride, uint32_t w, uint32_t h, uint32_t step, uint32_t bits, uint32_t turn, uint8_t *restrict line) {
    for (uint32_t y = 0; y < h; y++) {
        const uint8_t *row = from + (size_t)y * stride;
        if (turn == 0u) { screen_row(to + (size_t)y * w, row, w, step, bits, y); continue; }
        screen_row(line, row, w, step, bits, y);
        if (turn == 2u) { uint8_t *d = to + (size_t)(h - 1u - y) * w; for (uint32_t x = 0; x < w; x++) d[w - 1u - x] = line[x]; }
        else if (turn == 1u) for (uint32_t x = 0; x < w; x++) to[(size_t)x * h + (h - 1u - y)] = line[x];
        else for (uint32_t x = 0; x < w; x++) to[(size_t)(w - 1u - x) * h + y] = line[x];
    }
}

static inline int32_t screen_gap(int32_t a, int32_t b) { return a > b ? a - b : b - a; }

/// Television and DVDs film the two halves of a picture, every other row, a moment apart, so whatever moves gets ragged
/// edges. The first half stays, from row `first` on. Of the second, only what doesn't fit between its neighbours is made
/// anew from them, so whatever stands still keeps all its rows. `spare` has room for three rows.
static void screen_fields(uint8_t *plane, uint32_t w, uint32_t h, uint32_t first, uint8_t *restrict spare) {
    if (h < 4u || w < 8u) return;
    uint8_t *over = spare, *now = spare + w, *restrict torn = spare + 2u * (size_t)w;
    memcpy(over, plane + (size_t)(first ? 2u : 3u) * w, w);
    for (uint32_t y = 1u - first; y < h; y += 2u) {
        uint8_t *restrict to = plane + (size_t)y * w;
        const uint8_t *a = y ? to - w : to + w, *b = y + 1u < h ? to + w : a, *d = over, *e = y + 2u < h ? to + 2u * (size_t)w : d;
        memcpy(now, to, w);
        const uint8_t *restrict c = now;
        for (uint32_t x = 0; x < w; x++) {
            // Well above or below both neighbours, and more like the rows of its own half: that is no thin line.
            int32_t up = c[x] - a[x], down = c[x] - b[x], least = 10;
            int32_t off = ((up > least) & (down > least)) | ((up < -least) & (down < -least));
            int32_t kin = screen_gap(2 * c[x], d[x] + e[x]) < screen_gap(2 * c[x], a[x] + b[x]);
            torn[x] = (uint8_t)(off & kin);
        }
        for (uint32_t x = 3u; x + 3u < w; x++) {
            // What lies beside a torn dot is torn too, only less. Edges go on in the direction that fits best.
            uint8_t near = torn[x - 3u] | torn[x - 2u] | torn[x - 1u] | torn[x] | torn[x + 1u] | torn[x + 2u] | torn[x + 3u];
            int32_t g0 = screen_gap(a[x - 1u], b[x - 1u]) + screen_gap(a[x], b[x]) + screen_gap(a[x + 1u], b[x + 1u]) - 1;
            int32_t g1 = screen_gap(a[x - 2u], b[x]) + screen_gap(a[x - 1u], b[x + 1u]) + screen_gap(a[x], b[x + 2u]);
            int32_t g2 = screen_gap(a[x], b[x - 2u]) + screen_gap(a[x + 1u], b[x - 1u]) + screen_gap(a[x + 2u], b[x]);
            int32_t v0 = a[x] + b[x], v1 = a[x - 1u] + b[x + 1u], v2 = a[x + 1u] + b[x - 1u];
            int32_t v = g1 < g0 ? v1 : v0, g = g1 < g0 ? g1 : g0;
            v = g2 < g ? v2 : v;
            to[x] = near ? (uint8_t)((v + 1) >> 1) : to[x];
        }
        for (uint32_t i = 0; i < 6u; i++) { uint32_t x = i < 3u ? i : w - 6u + i; if (torn[x]) to[x] = (uint8_t)((a[x] + b[x] + 1) >> 1); }
        uint8_t *t = over; over = now; now = t;
    }
}

/// Takes a copy of the picture in `bytes`. False, and nothing changed, if it doesn't lie inside them.
static bool screen_put(Screen *s, const uint8_t *bytes, uint64_t len, const ScreenPicture *p) {
    if (!bytes || p->w == 0u || p->h == 0u || p->w > 16384u || p->h > 16384u || p->shape > 3u || p->bits < 8u || p->bits > 16u || p->matrix > 2u || p->turn > 3u || p->field > 2u) return false;
    if (p->shown_w == 0u || p->shown_h == 0u || p->shown_w > 65535u || p->shown_h > 65535u) return false;
    uint32_t cw = p->shape == 3u ? p->w : (p->w + 1u) / 2u, ch = p->shape < 2u ? (p->h + 1u) / 2u : p->h, wide = p->bits > 8u ? 2u : 1u;
    bool pairs = p->shape == 1u;
    for (uint32_t i = 0; i < (pairs ? 2u : 3u); i++) {
        uint64_t row = (uint64_t)(i ? cw : p->w) * wide * (i && pairs ? 2u : 1u), rows = i ? ch : p->h;
        if (p->stride[i] < row || p->offset[i] + (uint64_t)p->stride[i] * (rows - 1u) + row > len) return false;
    }
    size_t ny = (size_t)p->w * p->h, nc = (size_t)cw * ch;
    // Nothing that is made in halves is turned.
    bool halves = p->field && !p->turn;
    size_t line = halves ? 3u * (size_t)p->w : p->turn ? p->w : 0u;
    if (s->yuv_cap < ny + 2u * nc + line) {
        uint8_t *m = malloc(ny + 2u * nc + line);
        if (!m) return false;
        free(s->yuv);
        s->yuv = m;
        s->yuv_cap = ny + 2u * nc + line;
    }
    uint8_t *spare = s->yuv + ny + 2u * nc;
    screen_plane(s->yuv, bytes + p->offset[0], p->stride[0], p->w, p->h, 1u, p->bits, p->turn, spare);
    screen_plane(s->yuv + ny, bytes + p->offset[1], p->stride[1], cw, ch, pairs ? 2u : 1u, p->bits, p->turn, spare);
    screen_plane(s->yuv + ny + nc, bytes + (pairs ? p->offset[1] + wide : p->offset[2]), p->stride[pairs ? 1 : 2], cw, ch, pairs ? 2u : 1u, p->bits, p->turn, spare);
    if (halves) {
        screen_fields(s->yuv, p->w, p->h, p->field - 1u, spare);
        screen_fields(s->yuv + ny, cw, ch, p->field - 1u, spare);
        screen_fields(s->yuv + ny + nc, cw, ch, p->field - 1u, spare);
    }
    bool side = p->turn & 1u;
    s->w = side ? p->h : p->w; s->h = side ? p->w : p->h;
    s->cw = side ? ch : cw; s->ch = side ? cw : ch;
    // The colours sit on the left of each pair in the original picture. Turn that offset too.
    float shift = cw < p->w ? 0.25f : 0.0f;
    if (p->turn >= 2u) shift = -shift;
    s->shift_x = side ? 0.0f : shift;
    s->shift_y = side ? shift : 0.0f;
    s->shown_w = p->shown_w; s->shown_h = p->shown_h;
    static const double kr[3] = { 0.299, 0.2126, 0.2627 }, kb[3] = { 0.114, 0.0722, 0.0593 };
    double r = kr[p->matrix], b = kb[p->matrix], g = 1.0 - r - b, y = p->full ? 1.0 : 255.0 / 219.0, c = p->full ? 1.0 : 255.0 / 224.0;
    const double m[5] = { y, 2.0 * (1.0 - r) * c, -2.0 * b * (1.0 - b) / g * c, -2.0 * r * (1.0 - r) / g * c, 2.0 * (1.0 - b) * c };
    for (int i = 0; i < 5; i++) s->mat[i] = (int32_t)lround(m[i] * 8192.0);
    s->mat[5] = p->full ? 0 : 16;
    s->here = true;
    s->made = s->sent = false;
    return true;
}

/// Where the film goes in a window of `w` by `h`: as large as fits, in the middle.
static void screen_place(const Screen *s, uint32_t w, uint32_t h, uint32_t at[4]) {
    uint64_t fw = w, fh = ((uint64_t)w * s->shown_h + s->shown_w / 2u) / s->shown_w;
    if (fh > h) { fh = h; fw = ((uint64_t)h * s->shown_w + s->shown_h / 2u) / s->shown_h; }
    // One point more or less than the window is a rounding, and would be a line of black.
    if (fw + 1u >= w) fw = w;
    if (fh + 1u >= h) fh = h;
    at[2] = fw ? (uint32_t)fw : 1u; at[3] = fh ? (uint32_t)fh : 1u;
    at[0] = (w - at[2]) / 2u; at[1] = (h - at[3]) / 2u;
}

// --- without a graphics chip --------------------------------------------------------------------
/// Which two samples a point lies between, and how far from the first, in 1/64.
typedef struct { uint16_t a, b; uint8_t part; } ScreenStep;

/// `shift` is how far the first sample lies from the middle of what it stands for, in 1/4 of a sample.
static void screen_steps(ScreenStep *to, uint32_t n, uint32_t from, double shift) {
    for (uint32_t i = 0; i < n; i++) {
        double at = ((double)i + 0.5) * from / n - 0.5 + shift;
        if (at < 0.0) at = 0.0;
        if (at > from - 1u) at = from - 1u;
        uint32_t a = (uint32_t)at;
        to[i].a = (uint16_t)a;
        to[i].b = (uint16_t)(a + 1u < from ? a + 1u : a);
        to[i].part = (uint8_t)((at - a) * 64.0 + 0.5);
    }
}

/// A row of a plane at the height of `v`, stretched to `n` points.
static const uint8_t *screen_line(const uint8_t *plane, uint32_t w, ScreenStep v, const ScreenStep *restrict across, uint32_t n, uint8_t *restrict mixed, uint8_t *restrict to) {
    const uint8_t *restrict a = plane + (size_t)v.a * w, *restrict b = plane + (size_t)v.b * w, *row = a;
    if (v.part) {
        uint32_t p = v.part, q = 64u - p;
        for (uint32_t i = 0; i < w; i++) mixed[i] = (uint8_t)((a[i] * q + b[i] * p + 32u) >> 6);
        row = mixed;
    }
    // At half size a shift can be clamped at either end of the row.
    if (n == w && across[0].part == 0u && across[n - 1u].part == 0u) return row;
    for (uint32_t i = 0; i < n; i++) to[i] = (uint8_t)((row[across[i].a] * (64u - across[i].part) + row[across[i].b] * across[i].part + 32u) >> 6);
    return to;
}

static inline uint8_t screen_byte(int32_t v) { return (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v); }
/// The upper half of a product, which processors make 8 or 16 at a time.
static inline int16_t screen_part(int16_t a, int16_t b) { return (int16_t)(((int32_t)a * b) >> 16); }

/// Four bytes for each point: blue, green, red, or the other way round. Sums are in 1/16.
static void screen_colours(uint8_t *restrict o, const uint8_t *restrict y, const uint8_t *restrict u, const uint8_t *restrict v, uint32_t n, const int32_t m[6], bool rgb) {
    int16_t my = (int16_t)(m[0] * 2), rv = (int16_t)m[1], gu = (int16_t)m[2], gv = (int16_t)m[3], bu = (int16_t)m[4], black = (int16_t)m[5];
    int16_t first_u = rgb ? 0 : bu, first_v = rgb ? rv : 0, last_u = rgb ? bu : 0, last_v = rgb ? 0 : rv;
    for (uint32_t i = 0; i < n; i++) {
        int16_t l = (int16_t)(screen_part((int16_t)((y[i] - black) * 64), my) + 8), cu = (int16_t)((u[i] - 128) * 128), cv = (int16_t)((v[i] - 128) * 128);
        o[4u * i] = screen_byte((int16_t)(l + screen_part(cu, first_u) + screen_part(cv, first_v)) >> 4);
        o[4u * i + 1u] = screen_byte((int16_t)(l + screen_part(cu, gu) + screen_part(cv, gv)) >> 4);
        o[4u * i + 2u] = screen_byte((int16_t)(l + screen_part(cu, last_u) + screen_part(cv, last_v)) >> 4);
        o[4u * i + 3u] = 255u;
    }
}

/// The whole window as it goes out, the black around the film too.
static bool screen_make(Screen *s, uint32_t w, uint32_t h, bool rgb) {
    if (s->made && s->out_w == w && s->out_h == h) return true;
    size_t need = (size_t)w * h * 4u, lines = (size_t)(w > s->w ? w : s->w) + 16u;
    if (s->out_cap < need) {
        uint8_t *m = malloc(need);
        if (!m) return false;
        free(s->out);
        s->out = m;
        s->out_cap = need;
    }
    uint32_t at[4];
    screen_place(s, w, h, at);
    uint32_t fw = at[2], fh = at[3];
    uint8_t *spare = malloc(lines * 6u + ((size_t)fw * 2u + (size_t)fh * 2u) * sizeof(ScreenStep));
    if (!spare) return false;
    ScreenStep *across = (ScreenStep *)(void *)spare, *across_c = across + fw, *down = across_c + fw, *down_c = down + fh;
    uint8_t *row[6];
    for (int i = 0; i < 6; i++) row[i] = (uint8_t *)(down_c + fh) + (size_t)i * lines;
    screen_steps(across, fw, s->w, 0.0);
    screen_steps(across_c, fw, s->cw, s->shift_x);
    screen_steps(down, fh, s->h, 0.0);
    screen_steps(down_c, fh, s->ch, s->shift_y);
    const uint8_t *yp = s->yuv, *up = yp + (size_t)s->w * s->h, *vp = up + (size_t)s->cw * s->ch;
    const uint32_t black = 0xff000000u;
    for (uint32_t y = 0; y < h; y++) {
        uint32_t *o = (uint32_t *)(void *)(s->out + (size_t)y * w * 4u);
        if (y < at[1] || y >= at[1] + fh) { for (uint32_t x = 0; x < w; x++) o[x] = black; continue; }
        for (uint32_t x = 0; x < at[0]; x++) o[x] = black;
        for (uint32_t x = at[0] + fw; x < w; x++) o[x] = black;
        uint32_t f = y - at[1];
        const uint8_t *ly = screen_line(yp, s->w, down[f], across, fw, row[0], row[1]);
        const uint8_t *lu = screen_line(up, s->cw, down_c[f], across_c, fw, row[2], row[3]);
        const uint8_t *lv = screen_line(vp, s->cw, down_c[f], across_c, fw, row[4], row[5]);
        screen_colours((uint8_t *)(o + at[0]), ly, lu, lv, fw, s->mat, rgb);
    }
    free(spare);
    s->out_w = w; s->out_h = h;
    s->made = true;
    return true;
}

// --- with one -----------------------------------------------------------------------------------
static const char screen_wgsl[] =
    "struct U { place: vec4<f32>, a: vec4<f32>, b: vec4<f32> }\n"
    "@group(0) @binding(0) var ty: texture_2d<f32>;\n"
    "@group(0) @binding(1) var tu: texture_2d<f32>;\n"
    "@group(0) @binding(2) var tv: texture_2d<f32>;\n"
    "@group(0) @binding(3) var s: sampler;\n"
    "@group(0) @binding(4) var<uniform> u: U;\n"
    "struct O { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> }\n"
    "@vertex fn vs(@builtin(vertex_index) i: u32) -> O {\n"
    "  let q = vec2<f32>(f32(i & 1u), f32(i >> 1u));\n"
    "  let p = u.place.xy + q * u.place.zw;\n"
    "  return O(vec4<f32>(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0), q);\n"
    "}\n"
    // u.a: y, r-v, g-u, g-v. u.b: b-u, black, colour shift in x and y.
    "@fragment fn fs(o: O) -> @location(0) vec4<f32> {\n"
    "  let c = o.uv + u.b.zw;\n"
    "  let y = (textureSampleLevel(ty, s, o.uv, 0.0).r - u.b.y) * u.a.x;\n"
    "  let cu = textureSampleLevel(tu, s, c, 0.0).r - 0.50196078;\n"
    "  let cv = textureSampleLevel(tv, s, c, 0.0).r - 0.50196078;\n"
    "  return vec4<f32>(y + u.a.y * cv, y + u.a.z * cu + u.a.w * cv, y + u.b.x * cu, 1.0);\n"
    "}\n";

static Screen the_screen; // The app has one window.

/// The format without sRGB, because a film's values are ready to go out.
static WGPUTextureFormat screen_plain(WGPUTextureFormat f) {
    if (f == WGPUTextureFormat_BGRA8UnormSrgb) return WGPUTextureFormat_BGRA8Unorm;
    if (f == WGPUTextureFormat_RGBA8UnormSrgb) return WGPUTextureFormat_RGBA8Unorm;
    return f;
}

uint64_t peebee_screen_driver(uint8_t *to, uint64_t room) {
    uint64_t n = strlen(the_screen.driver);
    if (n > room) n = room;
    memcpy(to, the_screen.driver, n);
    return n;
}

/// What the window's buffers have to allow, besides being drawn into.
static void screen_configure(UiGpu *g, WGPUSurfaceConfiguration *cfg, WGPUTextureFormat views[2]) {
    Screen *s = &the_screen;
    if (!s->asked) {
        s->asked = true;
        WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
        if (wgpuAdapterGetInfo(g->adapter, &info) == WGPUStatus_Success) {
            s->no_chip = info.adapterType == WGPUAdapterType_CPU;
            snprintf(s->driver, sizeof s->driver, "%.*s, %.*s", (int)info.device.length, info.device.data ? info.device.data : "", (int)info.description.length, info.description.data ? info.description.data : "");
            wgpuAdapterInfoFreeMembers(info);
        }
        // Asked for its surface, wgpu-native 29 forgets to name CopyDst, though Mesa's software driver has it.
        // So this is only relied on without a chip, and a chip never needs it.
        s->may_copy = true;
        // For comparing the two ways on one machine.
        const char *way = getenv("PEEBEE_SCREEN");
        if (way && strcmp(way, "draw") == 0) s->no_chip = false;
    }
    WGPUTextureFormat plain = screen_plain(g->surface_fmt);
    bool bytes = plain == WGPUTextureFormat_BGRA8Unorm || plain == WGPUTextureFormat_RGBA8Unorm;
    if (!bytes) s->may_copy = false;
    if (s->no_chip && s->may_copy) cfg->usage |= WGPUTextureUsage_CopyDst;
    size_t n = 0;
    if (g->view_fmt != g->surface_fmt) views[n++] = g->view_fmt;
    if (plain != g->surface_fmt) views[n++] = plain;
    cfg->viewFormatCount = n;
    cfg->viewFormats = views;
}

static void screen_drop_textures(Screen *s) {
    for (int k = 0; k < 3; k++) {
        if (s->group[k]) wgpuBindGroupRelease(s->group[k]);
        s->group[k] = NULL;
        for (int i = 0; i < 3; i++) { if (s->tex[k][i]) wgpuTextureRelease(s->tex[k][i]); s->tex[k][i] = NULL; }
    }
    s->tex_w = 0;
}

static void screen_forget(void) {
    Screen *s = &the_screen;
    screen_drop_textures(s);
    if (s->pso) wgpuRenderPipelineRelease(s->pso);
    if (s->bgl) wgpuBindGroupLayoutRelease(s->bgl);
    if (s->sampler) wgpuSamplerRelease(s->sampler);
    if (s->uni) wgpuBufferRelease(s->uni);
    free(s->yuv);
    free(s->out);
    memset(s, 0, sizeof *s);
}

static bool screen_pipeline(UiGpu *g, Screen *s) {
    if (s->pso) return true;
    WGPUShaderSourceWGSL src = WGPU_SHADER_SOURCE_WGSL_INIT;
    src.code = sv(screen_wgsl);
    WGPUShaderModuleDescriptor md = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    md.nextInChain = &src.chain;
    WGPUShaderModule m = wgpuDeviceCreateShaderModule(g->device, &md);
    WGPUBindGroupLayoutEntry e[5];
    memset(e, 0, sizeof e);
    for (uint32_t i = 0; i < 5u; i++) {
        e[i].binding = i;
        e[i].visibility = i == 4u ? WGPUShaderStage_Vertex | WGPUShaderStage_Fragment : WGPUShaderStage_Fragment;
        if (i < 3u) { e[i].texture.sampleType = WGPUTextureSampleType_Float; e[i].texture.viewDimension = WGPUTextureViewDimension_2D; }
    }
    e[3].sampler.type = WGPUSamplerBindingType_Filtering;
    e[4].buffer.type = WGPUBufferBindingType_Uniform;
    e[4].buffer.minBindingSize = 48;
    WGPUBindGroupLayoutDescriptor ld = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    ld.entryCount = 5; ld.entries = e;
    s->bgl = wgpuDeviceCreateBindGroupLayout(g->device, &ld);
    WGPUPipelineLayoutDescriptor pd = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
    pd.bindGroupLayoutCount = 1; pd.bindGroupLayouts = &s->bgl;
    WGPUPipelineLayout pl = wgpuDeviceCreatePipelineLayout(g->device, &pd);
    WGPUColorTargetState t = WGPU_COLOR_TARGET_STATE_INIT;
    t.format = g->headless ? g->view_fmt : screen_plain(g->surface_fmt);
    t.writeMask = WGPUColorWriteMask_All;
    WGPUFragmentState f = WGPU_FRAGMENT_STATE_INIT;
    f.module = m; f.entryPoint = sv("fs"); f.targetCount = 1; f.targets = &t;
    WGPURenderPipelineDescriptor d = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    d.layout = pl; d.vertex.module = m; d.vertex.entryPoint = sv("vs");
    d.primitive.topology = WGPUPrimitiveTopology_TriangleStrip;
    d.primitive.cullMode = WGPUCullMode_None;
    d.multisample.count = 1; d.multisample.mask = 0xFFFFFFFFu;
    d.fragment = &f;
    s->pso = wgpuDeviceCreateRenderPipeline(g->device, &d);
    wgpuPipelineLayoutRelease(pl);
    wgpuShaderModuleRelease(m);
    WGPUSamplerDescriptor sd = WGPU_SAMPLER_DESCRIPTOR_INIT;
    sd.magFilter = sd.minFilter = WGPUFilterMode_Linear;
    s->sampler = wgpuDeviceCreateSampler(g->device, &sd);
    WGPUBufferDescriptor bd = WGPU_BUFFER_DESCRIPTOR_INIT;
    bd.size = 48; bd.usage = WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst;
    s->uni = wgpuDeviceCreateBuffer(g->device, &bd);
    return s->pso && s->sampler && s->uni;
}

/// Three sets of textures in turn: one that a frame on its way still reads is never written.
static bool screen_send(UiGpu *g, Screen *s) {
    if (s->sent) return true;
    if (s->w > g->max_dim || s->h > g->max_dim) return false;
    const uint32_t w[3] = { s->w, s->cw, s->cw }, h[3] = { s->h, s->ch, s->ch };
    if (s->tex_w != s->w || s->tex_h != s->h || s->tex_cw != s->cw || s->tex_ch != s->ch) {
        screen_drop_textures(s);
        for (int k = 0; k < 3; k++) {
            WGPUBindGroupEntry e[5];
            memset(e, 0, sizeof e);
            for (int i = 0; i < 3; i++) {
                WGPUTextureDescriptor td = WGPU_TEXTURE_DESCRIPTOR_INIT;
                td.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst;
                td.format = WGPUTextureFormat_R8Unorm;
                td.size = (WGPUExtent3D){ w[i], h[i], 1 };
                s->tex[k][i] = wgpuDeviceCreateTexture(g->device, &td);
                if (!s->tex[k][i]) return false;
                e[i].textureView = wgpuTextureCreateView(s->tex[k][i], NULL);
            }
            for (uint32_t i = 0; i < 5u; i++) e[i].binding = i;
            e[3].sampler = s->sampler;
            e[4].buffer = s->uni; e[4].size = 48;
            WGPUBindGroupDescriptor bd = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
            bd.layout = s->bgl; bd.entryCount = 5; bd.entries = e;
            s->group[k] = wgpuDeviceCreateBindGroup(g->device, &bd);
            for (int i = 0; i < 3; i++) wgpuTextureViewRelease(e[i].textureView);
            if (!s->group[k]) return false;
        }
        s->tex_w = s->w; s->tex_h = s->h; s->tex_cw = s->cw; s->tex_ch = s->ch;
    }
    s->at = (s->at + 1u) % 3u;
    const uint8_t *from = s->yuv;
    for (int i = 0; i < 3; i++) {
        WGPUTexelCopyTextureInfo to = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
        to.texture = s->tex[s->at][i];
        WGPUTexelCopyBufferLayout l = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
        l.bytesPerRow = w[i]; l.rowsPerImage = h[i];
        WGPUExtent3D x = { w[i], h[i], 1 };
        wgpuQueueWriteTexture(g->queue, &to, from, (size_t)w[i] * h[i], &l, &x);
        from += (size_t)w[i] * h[i];
    }
    return s->sent = true;
}

/// Whether nothing of the interface can be seen over the film. Controls that are out of the way are still drawn, for
/// screen readers, but so faint that it makes no difference, and drawing nothing at all is much faster.
static bool screen_alone(const QuadInst *quads, uint32_t qn, const TextRun *runs, uint32_t rn, const StrokeInst *strokes, uint32_t sn, const ImageInst *images, uint32_t in, uint32_t tn) {
    if (!the_screen.here || tn) return false;
    const float faint = 0.005f;
    for (uint32_t i = 0; i < qn; i++) {
        const QuadInst *q = &quads[i];
        if (q->kind != 0u || (float)q->fill.w > faint || (float)q->second_ink.w > faint || ((float)q->shadow.x > 0.01f && (float)q->shadow.w > faint)) return false;
    }
    for (uint32_t i = 0; i < rn; i++) if (runs[i].rgba[3] > 1u) return false;
    for (uint32_t i = 0; i < sn; i++) if ((float)strokes[i].ink.w > faint) return false;
    for (uint32_t i = 0; i < in; i++) if ((float)images[i].tint.w > faint) return false;
    return true;
}

/// The frame went out. `ns` is the clock then: how long the screen takes after that, nobody tells us yet.
static void screen_went(uint64_t ns) {
    Screen *s = &the_screen;
    if (s->here && s->shown != s->id) { s->shown = s->id; s->shown_ns = ns; }
}

/// Puts the film into the frame, with black around it. True if it did, and then nothing may clear the frame.
static bool screen_draw(UiGpu *g, WGPUCommandEncoder enc, WGPUTexture frame) {
    Screen *s = &the_screen;
    if (!s->here || !frame) return false;
    if (s->no_chip && s->may_copy) {
        if (!screen_make(s, g->px_w, g->px_h, screen_plain(g->surface_fmt) == WGPUTextureFormat_RGBA8Unorm)) return false;
        WGPUTexelCopyTextureInfo to = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
        to.texture = frame;
        WGPUTexelCopyBufferLayout l = WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT;
        l.bytesPerRow = g->px_w * 4u; l.rowsPerImage = g->px_h;
        WGPUExtent3D x = { g->px_w, g->px_h, 1 };
        wgpuQueueWriteTexture(g->queue, &to, s->out, (size_t)g->px_w * g->px_h * 4u, &l, &x);
        return true;
    }
    if (!screen_pipeline(g, s) || !screen_send(g, s)) return false;
    uint32_t at[4];
    screen_place(s, g->px_w, g->px_h, at);
    const float u[12] = {
        (float)at[0] / (float)g->px_w, (float)at[1] / (float)g->px_h, (float)at[2] / (float)g->px_w, (float)at[3] / (float)g->px_h,
        (float)s->mat[0] / 8192.0f, (float)s->mat[1] / 8192.0f, (float)s->mat[2] / 8192.0f, (float)s->mat[3] / 8192.0f,
        (float)s->mat[4] / 8192.0f, (float)s->mat[5] / 255.0f, s->shift_x / (float)s->cw, s->shift_y / (float)s->ch,
    };
    wgpuQueueWriteBuffer(g->queue, s->uni, 0, u, sizeof u);
    WGPUTextureViewDescriptor vd = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    vd.format = screen_plain(g->surface_fmt); vd.dimension = WGPUTextureViewDimension_2D; vd.mipLevelCount = 1; vd.arrayLayerCount = 1;
    WGPUTextureView view = wgpuTextureCreateView(frame, &vd);
    if (!view) return false;
    WGPURenderPassColorAttachment ca = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    ca.view = view; ca.loadOp = WGPULoadOp_Clear; ca.storeOp = WGPUStoreOp_Store; ca.clearValue = (WGPUColor){ 0, 0, 0, 1 };
    WGPURenderPassDescriptor r = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    r.colorAttachmentCount = 1; r.colorAttachments = &ca;
    WGPURenderPassEncoder p = wgpuCommandEncoderBeginRenderPass(enc, &r);
    wgpuRenderPassEncoderSetPipeline(p, s->pso);
    wgpuRenderPassEncoderSetBindGroup(p, 0, s->group[s->at], 0, NULL);
    wgpuRenderPassEncoderDraw(p, 4, 1, 0, 0);
    wgpuRenderPassEncoderEnd(p);
    wgpuRenderPassEncoderRelease(p);
    wgpuTextureViewRelease(view);
    return true;
}

// --- for screen.blood ---------------------------------------------------------------------------
/// The next frame shows this picture, whose number is `id`. 1 if it was taken; the bytes aren't needed afterwards.
uint64_t peebee_screen_put(const uint8_t *bytes, uint64_t len, const ScreenPicture *about, uint64_t count, uint64_t id) {
    if (!about || count != 1u || !screen_put(&the_screen, bytes, len, about)) return 0u;
    the_screen.id = id;
    return 1u;
}

/// The number of the last picture that went out, and what the clock said. Two numbers, or 0 if there is no room.
uint64_t peebee_screen_shown(uint64_t *to, uint64_t room) {
    if (!to || room < 2u) return 0u;
    to[0] = the_screen.shown; to[1] = the_screen.shown_ns;
    return 2u;
}

/// There is no film any more.
#include <unistd.h>
/// Has FontConfig look into the folder `at` first, if there is one. Before the window opens, and unless somebody chose a way of their own.
void peebee_screen_font(const uint8_t *at, uint64_t len) {
    char conf[4096];
    if (!len || len >= sizeof conf) return;
    memcpy(conf, at, len);
    conf[len] = 0;
    if (access(conf, R_OK) == 0) setenv("FONTCONFIG_FILE", conf, 0);
}

void peebee_screen_clear(void) {
    the_screen.here = false;
    the_screen.id = the_screen.shown = 0;
}
