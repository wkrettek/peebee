// Plays one film with mpv's library, for the window in `player.blood`, which starts it for each film and keeps it until
// the film is closed. So a jump is only a jump: the connection, the index and the decoders stay as they are. It is a
// program of its own because a damaged film may end it, and the window should stay.
//
//   peebee-player ADDRESS PLACE WIDTH HEIGHT VOLUME SPEED going|held known|guessed
//
// On its input come lines: `seek RUN PLACE`, `pause`, `go`, `volume LEVEL`, `speed RATE`. On its output come reports of 32
// bytes, `KIND RUN PLACE` and spaces: F is followed by a picture of WIDTH by HEIGHT in RGBA; W says that the film has to
// wait for data, G that it goes on, E that it is over, and X that it can't be played. RUN is the last jump that is done.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <mpv/client.h>
#include <mpv/render.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <unistd.h>

static int bell[2];
static void ring(void *what) { (void)what; if (write(bell[1], "!", 1) < 0) return; }

static void put(const void *what, size_t n) {
  for (const char *p = what; n > 0;) {
    ssize_t k = write(1, p, n);
    if (k < 0 && errno == EINTR) continue;
    if (k <= 0) _exit(0); // The window is gone.
    p += k; n -= (size_t)k;
  }
}
static void tell(char kind, long run, double at) {
  char s[80];
  int n = snprintf(s, sizeof s, "%c %ld %.6f", kind, run, at);
  while (n < 32) s[n++] = ' ';
  put(s, 32);
}
static void turn(mpv_handle *m, const char *name, int on) { mpv_set_property_async(m, 0, name, MPV_FORMAT_FLAG, &on); }
// Our volume says how many times as loud. mpv's goes by the ear, and is the cube root of that.
static double loud(double level) { return cbrt(level) * 100; }

int main(int c, char **v) {
  if (c != 9) return 2;
  prctl(PR_SET_PDEATHSIG, SIGKILL);
  if (getppid() == 1 || pipe2(bell, O_NONBLOCK | O_CLOEXEC) < 0) return 1;
  fcntl(1, F_SETPIPE_SZ, 1048576);
  // The film comes from this computer, whatever proxy there is.
  for (const char *const *p = (const char *const[]){"http_proxy", "HTTP_PROXY", "all_proxy", 0}; *p; p++) unsetenv(*p);
  const int w = atoi(v[3]), h = atoi(v[4]);
  char *pixels = 0, text[64];
  const size_t row = (size_t)w * 4, size = row * (size_t)h;
  if (w < 1 || h < 1 || posix_memalign((void **)&pixels, 64, size)) return 1;

  mpv_handle *m = mpv_create();
  if (!m) return 1;
  // Nothing of the person's own mpv, and nothing that a film could ask for: no scripts, no lists, no other files.
  static const char *const set[][2] = {
      {"config", "no"}, {"load-scripts", "no"}, {"ytdl", "no"}, {"access-references", "no"}, {"autoload-files", "no"}, {"input-default-bindings", "no"}, {"terminal", "no"},
      {"vo", "libmpv"}, {"ao", "pulse,alsa"}, {"audio-fallback-to-null", "yes"}, {"audio-client-name", "Peebee"}, {"hr-seek", "yes"}, {"keep-open", "yes"}, {"keepaspect", "no"}, {"sid", "no"}, {"vid", "1"}, {"aid", "1"},
      // The window gives a film its shape (keepaspect). Pictures from television are two halves of different moments. Others are left as they are.
      {"vf", "lavfi=[bwdif=mode=send_frame:deint=interlaced]"}, {"stream-lavf-o", "reconnect=1,reconnect_streamed=1,reconnect_delay_max=5"}, {"cache", "yes"}, {"demuxer-max-bytes", "100MiB"}, {"demuxer-max-back-bytes", "100MiB"}};
  for (size_t i = 0; i < sizeof set / sizeof *set; i++)
    if (mpv_set_option_string(m, set[i][0], set[i][1]) < 0) fprintf(stderr, "peebee-player: this mpv doesn't know %s\n", set[i][0]);
  // A converted film is a list of pieces, all from the server.
  const char *end = strrchr(v[1], '/');
  if (end && !strcmp(end, "/film.m3u8") && (mpv_set_option_string(m, "access-references", "yes") < 0 || mpv_set_option_string(m, "demuxer-lavf-o", "protocol_whitelist=[http,tcp]") < 0)) return 1;
  mpv_set_option_string(m, "start", v[2]);
  mpv_set_option_string(m, "speed", v[6]);
  mpv_set_option_string(m, "pause", strcmp(v[7], "going") ? "yes" : "no");
  snprintf(text, sizeof text, "%f", loud(atof(v[5])));
  mpv_set_option_string(m, "volume", text);
  // In a file without an index a jump lands anywhere near, and shows the next keyframe. So it starts to read this many
  // seconds earlier, and more if that wasn't enough.
  double early = strcmp(v[8], "guessed") ? 0 : 1.5;
  mpv_set_property(m, "hr-seek-demuxer-offset", MPV_FORMAT_DOUBLE, &early);
  mpv_render_context *r = 0;
  if (mpv_initialize(m) < 0 || mpv_render_context_create(&r, m, (mpv_render_param[]){{MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_SW}, {0}}) < 0) return 1;
  mpv_set_wakeup_callback(m, ring, 0);
  mpv_render_context_set_update_callback(r, ring, 0);
  mpv_observe_property(m, 1, "paused-for-cache", MPV_FORMAT_FLAG);
  mpv_observe_property(m, 2, "eof-reached", MPV_FORMAT_FLAG);
  mpv_observe_property(m, 3, "time-pos", MPV_FORMAT_DOUBLE);
  mpv_command_async(m, 0, (const char *[]){"loadfile", v[1], 0});

  // `asked` is the last jump that mpv took, and `run` the one that it is busy with or done with, to `to`. The film is at `at`.
  // mpv must not be asked for anything here: while it waits for its picture to be drawn it doesn't answer. It tells.
  long run = 0, asked = 0;
  double to = atof(v[2]), at = to;
  int64_t due = 0;
  int waits = 0, unsure = 0, held = 0;
  char line[256];
  size_t have = 0;
  struct pollfd on[2] = {{0, POLLIN, 0}, {bell[0], POLLIN, 0}};
  for (;;) {
    // A picture that isn't due yet waits here, and not in mpv, so that a jump is heard at once.
    int64_t left = due ? due - mpv_get_time_us(m) : -1;
    if (poll(on, 2, due ? (left > 0 ? (int)((left + 999) / 1000) : 0) : -1) < 0 && errno != EINTR) return 1;
    if (on[0].revents) {
      ssize_t k = read(0, line + have, sizeof line - 1 - have);
      if (k <= 0) _exit(0);
      have += (size_t)k; line[have] = 0;
      for (char *end; (end = strchr(line, '\n'));) {
        *end = 0;
        double x = 0;
        long n;
        if (sscanf(line, "seek %ld %63s", &n, text) == 2) { to = atof(text); mpv_command_async(m, (uint64_t)n, (const char *[]){"seek", text, "absolute+exact", 0}); }
        else if (!strcmp(line, "pause")) turn(m, "pause", 1);
        else if (!strcmp(line, "go")) turn(m, "pause", 0);
        else if (sscanf(line, "volume %lf", &x) == 1) { x = loud(x); mpv_set_property_async(m, 0, "volume", MPV_FORMAT_DOUBLE, &x); }
        else if (sscanf(line, "speed %lf", &x) == 1) mpv_set_property_async(m, 0, "speed", MPV_FORMAT_DOUBLE, &x);
        have -= (size_t)(end + 1 - line);
        memmove(line, end + 1, have + 1);
      }
      if (have == sizeof line - 1) return 1;
    }
    char rung[64];
    while (read(bell[0], rung, sizeof rung) > 0) {}
    for (mpv_event *e; (e = mpv_wait_event(m, 0))->event_id != MPV_EVENT_NONE;) {
      if (e->event_id == MPV_EVENT_COMMAND_REPLY && e->reply_userdata) asked = (long)e->reply_userdata;
      // Pictures from before may still come now. The one from there is drawn when the restart is told.
      else if (e->event_id == MPV_EVENT_SEEK) { run = asked; at = to; unsure = 1; }
      else if (e->event_id == MPV_EVENT_PLAYBACK_RESTART && early > 0) mpv_get_property_async(m, 1, "time-pos", MPV_FORMAT_DOUBLE);
      else if (e->event_id == MPV_EVENT_PLAYBACK_RESTART) { unsure = 0; held = 1; }
      else if (e->event_id == MPV_EVENT_GET_PROPERTY_REPLY) {
        const double got = e->error < 0 ? to : *(double *)((mpv_event_property *)e->data)->data;
        if (got > to + 0.3 && early < 12 && run == asked) {
          early *= 2;
          mpv_set_property_async(m, 0, "hr-seek-demuxer-offset", MPV_FORMAT_DOUBLE, &early);
          mpv_command_async(m, (uint64_t)run, (const char *[]){"seek", text, "absolute+exact", 0});
        } else { unsure = 0; held = 1; }
      }
      else if (e->event_id == MPV_EVENT_END_FILE) { mpv_event_end_file *f = e->data; tell(f->reason == MPV_END_FILE_REASON_EOF ? 'E' : 'X', run, 0); }
      else if (e->event_id == MPV_EVENT_SHUTDOWN) _exit(0);
      else if (e->event_id == MPV_EVENT_PROPERTY_CHANGE) {
        mpv_event_property *p = e->data;
        if (e->reply_userdata == 3 && p->format == MPV_FORMAT_DOUBLE) at = *(double *)p->data;
        if (p->format != MPV_FORMAT_FLAG) continue;
        int is = *(int *)p->data;
        if (e->reply_userdata == 1 && is != waits) { waits = is; tell(is ? 'W' : 'G', run, at); }
        if (e->reply_userdata == 2 && is) tell('E', run, at);
      }
    }
    if (mpv_render_context_update(r) & MPV_RENDER_UPDATE_FRAME) {
      mpv_render_frame_info next = {0};
      mpv_render_context_get_info(r, (mpv_render_param){MPV_RENDER_PARAM_NEXT_FRAME_INFO, &next});
      // mpv 0.37 gives it in billionths of a second, not in millionths as it says. No picture comes a second early.
      const int64_t soon = mpv_get_time_us(m) + 1000000;
      due = next.target_time > soon ? next.target_time / 1000 : next.target_time;
      if (due < 1 || due > soon) due = 1;
    }
    if (due && (unsure || due <= mpv_get_time_us(m) + 1000)) {
      due = 0;
      int wide[2] = {w, h}, wait = 0;
      size_t step = row;
      if (mpv_render_context_render(r, (mpv_render_param[]){{MPV_RENDER_PARAM_SW_SIZE, wide}, {MPV_RENDER_PARAM_SW_FORMAT, "rgba"}, {MPV_RENDER_PARAM_SW_STRIDE, &step}, {MPV_RENDER_PARAM_SW_POINTER, pixels}, {MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, &wait}, {0}}) >= 0) held = 1;
    }
    if (held && !unsure) { held = 0; tell('F', run, at); put(pixels, size); }
  }
}
