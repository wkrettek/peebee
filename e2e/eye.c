// The eye: presses keys and buttons as a person does, and says when the window shows which picture of a film, in one
// process and on one clock. X tells it that something was drawn (DAMAGE), and it reads two lines of the picture, so it
// neither waits nor disturbs. The films carry each picture's number as 20 cells across, in two bands: see films.mjs.
//
//   eye                Reads commands from stdin, one a line. All places are on the screen, all times in ms.
//     watch X Y W H    where the film is. From then on: "seen T TOP BOTTOM", whenever one of the numbers changes.
//                      -1 is no number there, -2 one that can't be read. Two numbers are a torn picture.
//     key NAME         press and let go: a letter, Left, Right, space, ...          "press T"
//     hold NAME N MS   the same N times, one each MS ms, as a held key does         "press T" each time
//     move X Y         the pointer
//     click            its left button, down and up                                 "press T"
//     down, up         one of the two                                               "press T", "up T"
//     save FILE        the watched part as it is now, 4 bytes a dot (BGRX)          "saved T W H"
//   eye --try N        How long the eye itself takes: N presses on a window of its own that answers at once.
//
//   cc -O2 -o build/eye e2e/eye.c -lxcb -lxcb-damage -lxcb-shm -lxcb-xtest -lxcb-keysyms -lX11
#include <X11/Xlib.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/shm.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <xcb/damage.h>
#include <xcb/shm.h>
#include <xcb/xcb.h>
#include <xcb/xcb_keysyms.h>
#include <xcb/xtest.h>

static xcb_connection_t *c;
static xcb_screen_t *screen;
static uint32_t *dots; // shared with the X server
static xcb_shm_seg_t shared;
static xcb_damage_damage_t damage;
static int drawn; // the number of the DAMAGE event

static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static void die(const char *why) { fprintf(stderr, "eye: %s\n", why); exit(1); }

static void open_screen(void) {
  c = xcb_connect(0, 0);
  if (xcb_connection_has_error(c)) die("no display");
  screen = xcb_setup_roots_iterator(xcb_get_setup(c)).data;
}
static void open_eye(void) {
  open_screen();
  const xcb_query_extension_reply_t *q = xcb_get_extension_data(c, &xcb_damage_id);
  if (!q || !q->present) die("this display has no DAMAGE");
  drawn = q->first_event + XCB_DAMAGE_NOTIFY;
  free(xcb_damage_query_version_reply(c, xcb_damage_query_version(c, 1, 1), 0));
  int id = shmget(IPC_PRIVATE, (size_t)screen->width_in_pixels * screen->height_in_pixels * 4, 0600);
  if (id < 0 || (dots = shmat(id, 0, 0)) == (void *)-1) die("no shared memory");
  shared = xcb_generate_id(c);
  free(xcb_request_check(c, xcb_shm_attach_checked(c, shared, id, 0)));
  shmctl(id, IPC_RMID, 0); // goes when both have let go
  damage = xcb_generate_id(c);
  xcb_damage_create(c, damage, screen->root, XCB_DAMAGE_REPORT_LEVEL_NON_EMPTY);
  xcb_flush(c);
}

/// Copies part of the screen into `dots`. The copy is whole, because the X server does one thing at a time.
static int look(int x, int y, int w, int h) {
  xcb_shm_get_image_reply_t *r = xcb_shm_get_image_reply(c, xcb_shm_get_image(c, screen->root, x, y, w, h, ~0u, XCB_IMAGE_FORMAT_Z_PIXMAP, shared, 0), 0);
  free(r);
  return r != 0;
}

/// The number in one line of `w` dots: white, black, 16 bits in Gray code, 2 for checking.
static int number(const uint32_t *line, int w) {
  int cell[20];
  for (int i = 0; i < 20; i++) {
    // The middle half of each cell, by its green.
    int from = (i * 4 + 1) * w / 80, to = (i * 4 + 3) * w / 80, sum = 0;
    for (int x = from; x < to; x++) sum += line[x] >> 8 & 255;
    cell[i] = to > from ? sum / (to - from) : 0;
  }
  if (cell[0] - cell[1] < 90) return -1;
  int middle = (cell[0] + cell[1]) / 2, gray = 0, check = 0;
  for (int i = 0; i < 16; i++) { int v = cell[2 + i] > middle; gray = gray * 2 + v; check ^= v << (i & 1); }
  if ((cell[18] > middle) != (check & 1) || (cell[19] > middle) != (check >> 1)) return -2;
  int n = gray;
  for (int s = 1; s < 16; s <<= 1) n ^= n >> s;
  return n;
}

static int X, Y, W, H, top = -9, bottom = -9;
static void see(void) {
  if (!W) return;
  int upper = Y + H * 18 / 100, lower = Y + H * 82 / 100, a = look(X, upper, W, 1) ? number(dots, W) : -1, b = -1;
  // Something may be drawn between the two looks. Only what stays apart is torn.
  for (int before = -9; before != a;) {
    before = a;
    b = look(X, lower, W, 1) ? number(dots, W) : -1;
    if (a != b) a = look(X, upper, W, 1) ? number(dots, W) : -1;
  }
  if (a == top && b == bottom) return;
  top = a, bottom = b;
  printf("seen %.3f %d %d\n", now(), a, b);
}

static void send(int type, int detail, int x, int y) { xcb_test_fake_input(c, type, detail, 0, screen->root, x, y, 0); }
static void tell(const char *what) { double t = now(); xcb_flush(c); printf("%s %.3f\n", what, t); }

static xcb_key_symbols_t *keys;
static int code_of(const char *name) {
  if (!keys) keys = xcb_key_symbols_alloc(c);
  xcb_keycode_t *k = xcb_key_symbols_get_keycode(keys, (xcb_keysym_t)XStringToKeysym(name));
  int code = k ? k[0] : 0;
  free(k);
  if (!code) fprintf(stderr, "eye: no key %s\n", name);
  return code;
}
static void press(int code) { send(XCB_KEY_PRESS, code, 0, 0); send(XCB_KEY_RELEASE, code, 0, 0); tell("press"); }

static int held, left_over;
static double every, next;

static void obey(char *line) {
  char word[32] = "", name[512] = "";
  int a, b, w, h;
  double ms;
  sscanf(line, "%31s", word);
  if (!strcmp(word, "watch") && sscanf(line, "%*s %d %d %d %d", &a, &b, &w, &h) == 4) {
    if (a < 0 || b < 0 || w < 20 || h < 1 || a + w > screen->width_in_pixels || b + h > screen->height_in_pixels) die("that is not on the screen");
    X = a, Y = b, W = w, H = h, top = bottom = -9;
    see();
  } else if (!strcmp(word, "key") && sscanf(line, "%*s %31s", name) == 1) {
    int k = code_of(name);
    if (k) press(k);
  } else if (!strcmp(word, "hold") && sscanf(line, "%*s %31s %d %lf", name, &a, &ms) == 3) {
    held = code_of(name), left_over = held ? a : 0, every = ms, next = now();
  } else if (!strcmp(word, "move") && sscanf(line, "%*s %d %d", &a, &b) == 2) {
    send(XCB_MOTION_NOTIFY, 0, a, b);
    xcb_flush(c);
  } else if (!strcmp(word, "click")) {
    send(XCB_BUTTON_PRESS, 1, 0, 0);
    send(XCB_BUTTON_RELEASE, 1, 0, 0);
    tell("press");
  } else if (!strcmp(word, "down")) {
    send(XCB_BUTTON_PRESS, 1, 0, 0);
    tell("press");
  } else if (!strcmp(word, "up")) {
    send(XCB_BUTTON_RELEASE, 1, 0, 0);
    tell("up");
  } else if (!strcmp(word, "save") && sscanf(line, "%*s %511s", name) == 1 && W) {
    FILE *f = look(X, Y, W, H) ? fopen(name, "wb") : 0;
    if (!f) die("could not save the picture");
    fwrite(dots, 4, (size_t)W * H, f);
    fclose(f);
    printf("saved %.3f %d %d\n", now(), W, H);
  } else fprintf(stderr, "eye: what is \"%s\"?\n", line);
}

static void run(void) {
  static char line[1024];
  size_t have = 0;
  struct pollfd on[2] = {{0, POLLIN, 0}, {xcb_get_file_descriptor(c), POLLIN, 0}};
  setvbuf(stdout, 0, _IOLBF, 0);
  puts("ready");
  for (;;) {
    int news = 0;
    for (xcb_generic_event_t *e; (e = xcb_poll_for_event(c)); free(e)) news |= (e->response_type & 127) == drawn;
    if (xcb_connection_has_error(c)) die("the display is gone");
    // First say that we have heard, and then look: what is drawn after the look is told again.
    if (news) { xcb_damage_subtract(c, damage, 0, 0); see(); continue; }
    if (left_over && now() >= next) { press(held); left_over--; next += every; continue; }
    int wait = left_over ? (int)(next - now()) + 1 : -1;
    xcb_flush(c);
    if (poll(on, 2, wait) < 0) die("poll");
    if (on[0].revents) {
      ssize_t n = read(0, line + have, sizeof line - 1 - have);
      if (n <= 0) return;
      have += n;
      line[have] = 0;
      for (char *end; (end = strchr(line, '\n')); have = strlen(line)) { *end = 0; obey(line); memmove(line, end + 1, strlen(end + 1) + 1); }
      if (have == sizeof line - 1) die("that line is too long");
    }
  }
}

// --- how long the eye itself takes ---
static void paint(volatile double *at) {
  open_screen();
  xcb_window_t w = xcb_generate_id(c);
  uint32_t v[] = {screen->black_pixel, XCB_EVENT_MASK_KEY_PRESS};
  xcb_create_window(c, 0, w, screen->root, 0, 0, 1280, 720, 0, 1, screen->root_visual, XCB_CW_BACK_PIXEL | XCB_CW_EVENT_MASK, v);
  xcb_map_window(c, w);
  xcb_flush(c);
  usleep(200000);
  xcb_set_input_focus(c, 1, w, 0);
  int id = shmget(IPC_PRIVATE, 1280 * 720 * 4, 0600);
  uint32_t *p = shmat(id, 0, 0);
  xcb_shm_seg_t g = xcb_generate_id(c);
  free(xcb_request_check(c, xcb_shm_attach_checked(c, g, id, 0)));
  shmctl(id, IPC_RMID, 0);
  xcb_gcontext_t gc = xcb_generate_id(c);
  xcb_create_gc(c, gc, w, 0, 0);
  xcb_flush(c);
  int n = 0;
  for (xcb_generic_event_t *e; (e = xcb_wait_for_event(c)); free(e)) {
    if ((e->response_type & 127) != XCB_KEY_PRESS) continue;
    n++;
    int gray = n ^ n >> 1, check = 0, cell[20] = {1, 0};
    for (int i = 0; i < 16; i++) { cell[2 + i] = gray >> (15 - i) & 1; check ^= cell[2 + i] << (i & 1); }
    cell[18] = check & 1, cell[19] = check >> 1;
    for (int x = 0; x < 1280; x++) p[x] = cell[x / 64] ? 0xebebeb : 0x101010;
    for (int y = 1; y < 720; y++) memcpy(p + y * 1280, p, 1280 * 4);
    xcb_shm_put_image(c, w, gc, 1280, 720, 0, 0, 1280, 720, 0, 0, screen->root_depth, XCB_IMAGE_FORMAT_Z_PIXMAP, 0, g, 0);
    xcb_flush(c);
    at[n & 1023] = now();
  }
}
static int by_size(const void *a, const void *b) { double x = *(double *)a - *(double *)b; return (x > 0) - (x < 0); }
static int try(int n) {
  if (n < 1 || n > 1000) die("1 to 1000 presses");
  double *at = mmap(0, 8192, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0), all[1000], own[1000];
  pid_t kid = fork();
  if (!kid) { paint(at); exit(0); }
  usleep(600000);
  open_eye();
  X = Y = 0, W = 1280, H = 720;
  int code = code_of("a"), wrong = 0;
  if (!freopen("/dev/null", "w", stdout)) die("no /dev/null");
  for (int i = 1; i <= n; i++) {
    usleep(40000 + i % 7 * 3000);
    double t = now();
    press(code);
    while (top != i || bottom != i) {
      if (now() - t > 2000) { kill(kid, SIGKILL); die("the window didn't answer"); }
      xcb_generic_event_t *e = xcb_poll_for_event(c);
      if (!e) { struct pollfd p = {xcb_get_file_descriptor(c), POLLIN, 0}; poll(&p, 1, 100); continue; }
      int news = (e->response_type & 127) == drawn;
      free(e);
      if (news) { xcb_damage_subtract(c, damage, 0, 0); see(); wrong += top != bottom || (top >= 0 && top != i && top != i - 1); }
    }
    double seen = now();
    all[i - 1] = seen - t, own[i - 1] = seen - at[i & 1023];
  }
  kill(kid, SIGKILL);
  wait(0);
  qsort(all, n, 8, by_size);
  qsort(own, n, 8, by_size);
  fprintf(stderr, "press to seen: middle %.2f, one in 20 over %.2f ms. Of that, drawn to seen: %.2f and %.2f. Wrong numbers: %d\n", all[n / 2], all[n * 95 / 100], own[n / 2], own[n * 95 / 100], wrong);
  return wrong != 0;
}

int main(int n, char **a) {
  if (n == 3 && !strcmp(a[1], "--try")) return try(atoi(a[2]));
  if (n != 1) die("eye, or eye --try N");
  open_eye();
  run();
}
