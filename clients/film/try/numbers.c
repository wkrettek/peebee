// Stands in for the film helper, for tests of the app's side: a "film" of 64-byte records that only hold their number, with a
// keyframe every 96, 24 a second. It draws the number that it found in the film's own bytes. So a block that was swapped or
// written over while it was lent shows as a wrong picture.
#include "../film.h"
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <signal.h>
#include <unistd.h>
enum { RECORD = 64, EACH = 96, W = 640, H = 16 };
static FilmMessage in, open_, goal;
static uint8_t *film, *pics;
static uint64_t picture, need, held[64], lent;
static int have_slot = -1, waits;
static uint64_t have_block;
static void say(FilmMessage m, uint32_t kind, uint64_t run) { m.kind = kind; m.version = FILM_VERSION; m.run = run; if (send(3, &m, sizeof m, 0) != sizeof m) _exit(0); }
static void back(void) { if (have_slot < 0) return; say((FilmMessage){.back.loan = lent}, FILM_BACK, goal.run); have_slot = -1; }
// Takes in one message. 1 if it was a new goal.
static int hear(void) {
  if (recv(3, &in, sizeof in, 0) != sizeof in) _exit(0);
  if (in.kind == FILM_GOAL) { goal = in; return 1; }
  if (in.kind == FILM_ROOM) { open_.open.pictures = in.room.pictures; open_.open.picture_bytes = in.room.picture_bytes; }
  if (in.kind == FILM_FREE) for (int i = 0; i < 64; i++) if (held[i] == in.release.picture) held[i] = 0;
  if (in.kind == FILM_HAVE) {
    // Only the block that is waited for is kept. The others go back at once.
    if (waits && have_slot < 0 && in.have.block == need) { have_slot = (int)in.have.slot; have_block = in.have.block; lent = in.have.loan; }
    else say((FilmMessage){.back.loan = in.have.loan}, FILM_BACK, in.run);
  }
  return 0;
}
// The number in a record, or -1 if a new goal came meanwhile.
static int64_t number(uint64_t n) {
  const uint64_t byte = n * RECORD;
  if (have_slot < 0 || have_block != byte / FILM_BLOCK_BYTES) {
    back();
    need = byte / FILM_BLOCK_BYTES;
    say((FilmMessage){.need = {.byte = byte}}, FILM_NEED, goal.run);
    waits = 1;
    while (have_slot < 0) if (hear()) { waits = 0; return -1; }
    waits = 0;
  }
  uint32_t got;
  memcpy(&got, film + (size_t)have_slot * FILM_BLOCK_BYTES + byte % FILM_BLOCK_BYTES, 4);
  return got;
}
static int64_t at(uint64_t n) { return (int64_t)(n * 1000000 + 23) / 24; }
static int show(uint64_t n, int flags) {
  const int64_t got = number(n);
  if (got < 0) return 0;
  int s = 0;
  while (held[s]) if (++s == (int)open_.open.pictures) { if (hear()) return 0; s = 0; }
  uint8_t *p = pics + (size_t)s * open_.open.picture_bytes;
  memset(p, 128, W * H * 3 / 2);
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) p[y * W + x] = x < 512 && got >> (31 - x / 16) & 1 ? 235 : 16;
  held[s] = ++picture;
  say((FilmMessage){.picture = {.picture = picture, .at_us = at(n), .duration_us = 41667, .slot = (uint32_t)s, .offset = {0, W * H, W * H * 5 / 4}, .stride = {W, W / 2, W / 2}, .width = W, .height = H, .sar_num = 1, .sar_den = 1, .layout = FILM_YUV420P, .bits = 8, .flags = (uint8_t)flags}}, FILM_PICTURE, goal.run);
  return 1;
}
int main(void) {
  prctl(PR_SET_PDEATHSIG, SIGKILL);
  while (open_.kind != FILM_OPEN) { hear(); open_ = in; }
  film = mmap(0, (size_t)open_.open.blocks * FILM_BLOCK_BYTES, PROT_READ, MAP_SHARED, 4, 0);
  pics = mmap(0, 536870912, PROT_READ | PROT_WRITE, MAP_SHARED, 5, 0);
  if (film == MAP_FAILED || pics == MAP_FAILED) return 1;
  say((FilmMessage){.track_info = {.duration_us = (int64_t)(open_.open.size / RECORD) * 1000000 / 24, .width = W, .height = H, .sar_num = 1, .sar_den = 1}}, FILM_KIND, 0);
  say((FilmMessage){.ready = {.tracks = 1, .seekable = 1}}, FILM_READY, 0);
  while (!open_.open.pictures) hear();
  const uint64_t all = (uint64_t)open_.open.size / RECORD;
  uint64_t done = 0;
  for (;;) {
    while (goal.run == done) hear();
    done = goal.run;
    uint64_t want = 0, key;
    // The last one at or before the place.
    want = (uint64_t)goal.goal.at_us * 24 / 1000000;
    while (at(want + 1) <= goal.goal.at_us) want++;
    while (want && at(want) > goal.goal.at_us) want--;
    if (want >= all) want = all - 1;
    key = want - want % EACH;
    if (key != want && !show(key, FILM_KEY)) continue;
    // It "decodes" everything in between, so more than one block is read.
    uint64_t n = key;
    while (n < want && number(n) >= 0) n++;
    if (n == want && goal.run == done) show(want, FILM_FINAL | (key == want ? FILM_KEY : 0));
    back();
  }
}
