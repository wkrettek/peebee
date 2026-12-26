// The bar for our own player (#349): the best that libmpv can do in the same window. Only for measuring, never shipped.
// libmpv (build.sh) runs inside the app, and hands over its pictures as they were decoded, into memory of ours, from which
// FilmScreen puts them on the screen like those of our own player. Nothing here waits for mpv: it says when it has something.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <locale.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include "mpv/client.h"
#include "mpv/render.h"

// What clients/bar/planes.patch gives instead of RGB.
typedef struct { uint8_t *to; size_t room; int w, h, planes, bits, across, down, matrix, full; size_t offset[3], step[3]; } Planes;
enum { ROOM = 64 << 20 };

#define CALLS(X) X(create) X(initialize) X(set_option_string) X(command_async) X(set_property_async) X(wait_event) X(set_wakeup_callback) X(terminate_destroy) \
  X(render_context_create) X(render_context_set_update_callback) X(render_context_update) X(render_context_render) X(render_context_free) X(observe_property)
#define X(name) static __typeof__(&mpv_##name) name##_;
CALLS(X)
#undef X

static mpv_handle *m;
static mpv_render_context *r;
static int bell[2] = {-1, -1};
static uint8_t *pixels;
// `want` is the place of the last press. `rough`: mpv goes to the keyframe before it first, and to the exact picture afterwards.
static double want, at;
static int rough, quick;

static void ring(void *what) { (void)what; if (write(bell[1], "!", 1) < 0) return; }

static void go(int near) {
  char to[40];
  snprintf(to, sizeof to, "%.6f", want);
  rough = near;
  // mpv leaves out jumps that a later one has overtaken.
  const char *seek[] = {"seek", to, near ? "absolute+keyframes" : "absolute+exact", 0};
  command_async_(m, 1, seek);
}

// Opens a film at a place. Gives the number of the bell, or -1.
int64_t peebee_bar_open(const uint8_t *url, uint64_t n, double from, uint64_t going) {
  char path[4096], start[40];
  if (n >= sizeof path) return -1;
  memcpy(path, url, n); path[n] = 0;
  if (!create_) {
    void *lib = dlopen(getenv("PEEBEE_BAR"), RTLD_NOW | RTLD_LOCAL);
    if (!lib) { fprintf(stderr, "peebee: %s\n", dlerror()); return -1; }
#define X(name) if (!(name##_ = (__typeof__(name##_))dlsym(lib, "mpv_" #name))) return -1;
    CALLS(X)
#undef X
    if (posix_memalign((void **)&pixels, 64, ROOM) || pipe2(bell, O_NONBLOCK | O_CLOEXEC) < 0) return -1;
    // libmpv insists on it.
    setlocale(LC_NUMERIC, "C");
  }
  const char *way = getenv("PEEBEE_BAR_WAY");
  quick = way && !strcmp(way, "quick");
  m = create_();
  if (!m) return -1;
  static const char *const set[][2] = {{"config", "no"}, {"load-scripts", "no"}, {"ytdl", "no"}, {"terminal", "no"}, {"input-default-bindings", "no"}, {"osc", "no"}, {"osd-level", "0"}, {"sid", "no"},
      {"vo", "libmpv"}, {"hwdec", "no"}, {"ao", "null"}, {"keep-open", "yes"}, {"hr-seek", "yes"}, {"hr-seek-framedrop", "yes"}, {"cache", "yes"},
      // As much as our own player holds, and no more waiting than it does.
      {"demuxer-max-bytes", "64MiB"}, {"demuxer-max-back-bytes", "64MiB"}, {"demuxer-seekable-cache", "yes"}, {"cache-pause", "no"}, {"video-latency-hacks", "yes"}, {"vd-queue-enable", "no"}};
  for (size_t i = 0; i < sizeof set / sizeof *set; i++) if (set_option_string_(m, set[i][0], set[i][1]) < 0) fprintf(stderr, "peebee: this mpv doesn't know %s\n", set[i][0]);
  snprintf(start, sizeof start, "%.6f", from);
  set_option_string_(m, "start", start);
  set_option_string_(m, "pause", going ? "no" : "yes");
  // More for trying out: PEEBEE_BAR_SET="name=value name=value".
  char more[1024]; snprintf(more, sizeof more, "%s", getenv("PEEBEE_BAR_SET") ? getenv("PEEBEE_BAR_SET") : "");
  for (char *w = strtok(more, " "); w; w = strtok(0, " ")) { char *is = strchr(w, '='); if (is) { *is = 0; if (set_option_string_(m, w, is + 1) < 0) fprintf(stderr, "peebee: this mpv doesn't take %s\n", w); } }
  mpv_render_param sw[] = {{MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_SW}, {0}};
  if (initialize_(m) < 0 || render_context_create_(&r, m, sw) < 0) return -1;
  set_wakeup_callback_(m, ring, 0);
  render_context_set_update_callback_(r, ring, 0);
  observe_property_(m, 2, "time-pos", MPV_FORMAT_DOUBLE);
  want = at = from; rough = 0;
  const char *load[] = {"loadfile", path, 0};
  return command_async_(m, 2, load) < 0 ? -1 : bell[0];
}
void peebee_bar_seek(double to) { if (m) { want = to; go(quick); } }
void peebee_bar_pause(uint64_t on) { int is = on != 0; if (m) set_property_async_(m, 0, "pause", MPV_FORMAT_FLAG, &is); }
void peebee_bar_close(void) {
  if (r) render_context_free_(r);
  if (m) terminate_destroy_(m);
  r = 0; m = 0;
}
double peebee_bar_place(void) { return at; }

// What is new: 1 a picture, whose description is in `to` as numbers, 2 the jump is done, 4 the film can't be played, 8 it is over.
uint64_t peebee_bar_step(uint64_t *to, uint64_t room) {
  char rung[64];
  uint64_t news = 0;
  if (!m || room < 16) return 0;
  while (read(bell[0], rung, sizeof rung) > 0) {}
  for (mpv_event *e; (e = wait_event_(m, 0))->event_id != MPV_EVENT_NONE;) {
    if (e->event_id == MPV_EVENT_PLAYBACK_RESTART) { if (rough) go(0); else news |= 2; }
    else if (e->event_id == MPV_EVENT_COMMAND_REPLY && e->error < 0) { if (e->reply_userdata == 2) news |= 4; }
    else if (e->event_id == MPV_EVENT_END_FILE) news |= ((mpv_event_end_file *)e->data)->reason == MPV_END_FILE_REASON_ERROR ? 4 : 8;
    else if (e->event_id == MPV_EVENT_PROPERTY_CHANGE) { mpv_event_property *p = e->data; if (p->format == MPV_FORMAT_DOUBLE) at = *(double *)p->data; }
  }
  if (!(render_context_update_(r) & MPV_RENDER_UPDATE_FRAME)) return news;
  Planes o = {.to = pixels, .room = ROOM};
  int wide[2] = {1920, 1080}, wait = 0;
  size_t step = 1920 * 4;
  mpv_render_param how[] = {{MPV_RENDER_PARAM_SW_SIZE, wide}, {MPV_RENDER_PARAM_SW_FORMAT, "planes"}, {MPV_RENDER_PARAM_SW_STRIDE, &step}, {MPV_RENDER_PARAM_SW_POINTER, &o}, {MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &wait}, {0}};
  if (render_context_render_(r, how) < 0 || !o.w) return news;
  uint64_t all[16] = {(uintptr_t)pixels, ROOM, (uint64_t)o.w, (uint64_t)o.h, (uint64_t)o.planes, (uint64_t)o.bits, (uint64_t)o.across, (uint64_t)o.down, (uint64_t)o.matrix, (uint64_t)o.full, o.offset[0], o.offset[1], o.offset[2], o.step[0], o.step[1], o.step[2]};
  memcpy(to, all, sizeof all);
  return news | 1;
}
