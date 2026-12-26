// The app's side for the sound of a film: hear HELPER FILM OUT SECONDS [AT_US | t:STREAM | w:MS]...
// Jumps, plays, and writes the sound that comes to OUT.0, OUT.1 and so on. t: takes another sound track where the film is,
// and w: waits before the next, so that a jump comes in the middle of something. One line for each says what came.
#define _GNU_SOURCE
#include "../film.h"
#include <assert.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

enum { BLOCKS = 32, FRAMES = 96000 };
static int conn, film;
static unsigned char *input;
static const float *ring;
static uint64_t loan, heard, lent[BLOCKS], loans[BLOCKS];
static struct stat file;
static unsigned wanted; // Blocks that the sound asked for.

static double ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static void say(FilmMessage m) { m.version = FILM_VERSION; assert(send(conn, &m, sizeof m, MSG_NOSIGNAL) == sizeof m); }
// The next message, or none after `wait` ms. The film's blocks are given on the way.
static int next(FilmMessage *m, int wait) {
  for (;;) {
    struct pollfd p = {conn, POLLIN, 0};
    if (poll(&p, 1, wait) <= 0) return 0;
    if (recv(conn, m, sizeof *m, 0) != sizeof *m) { fprintf(stderr, "the helper is gone\n"); exit(1); }
    assert(m->version == FILM_VERSION);
    if (m->kind == FILM_BACK) {
      int i = 0;
      while (i < BLOCKS && loans[i] != m->back.loan) i++;
      assert(i < BLOCKS);
      loans[i] = lent[i] = 0;
    } else if (m->kind == FILM_NEED) {
      uint64_t block = m->need.byte / FILM_BLOCK_BYTES;
      wanted += m->need.cursor == FILM_AUDIO;
      if (m->need.byte >= (uint64_t)file.st_size) {
        say((FilmMessage){.kind = FILM_NONE, .run = m->run, .none = {.block = block, .cursor = m->need.cursor, .reason = FILM_PAST_END}});
        continue;
      }
      int i = 0;
      while (i < BLOCKS && lent[i]) i++;
      assert(i < BLOCKS);
      ssize_t n = pread(film, input + (size_t)i * FILM_BLOCK_BYTES, FILM_BLOCK_BYTES, block * FILM_BLOCK_BYTES);
      assert(n > 0);
      lent[i] = 1;
      loans[i] = ++loan;
      say((FilmMessage){.kind = FILM_HAVE, .run = m->run, .have = {.loan = loan, .block = block, .slot = i, .valid = n, .cursor = m->need.cursor, .eof = n < FILM_BLOCK_BYTES}});
    } else return 1;
  }
}
static int memory(const char *name, size_t bytes) { int fd = memfd_create(name, MFD_CLOEXEC); assert(fd >= 0 && !ftruncate(fd, bytes)); return fd; }

int main(int argc, char **argv) {
  assert(argc > 5);
  film = open(argv[2], O_RDONLY | O_CLOEXEC);
  assert(film >= 0 && !fstat(film, &file));
  const double seconds = atof(argv[4]);
  int blocks = memory("blocks", (size_t)BLOCKS * FILM_BLOCK_BYTES), pictures = memory("pictures", FILM_POOL_BYTES), sound = memory("sound", FRAMES * 8), both[2];
  input = mmap(0, (size_t)BLOCKS * FILM_BLOCK_BYTES, PROT_READ | PROT_WRITE, MAP_SHARED, blocks, 0);
  ring = mmap(0, FRAMES * 8, PROT_READ, MAP_SHARED, sound, 0);
  assert(input != MAP_FAILED && ring != MAP_FAILED && !socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, both));
  pid_t pid = fork();
  if (!pid) {
    int from[] = {both[1], blocks, pictures, sound}, to[4];
    for (int i = 0; i < 4; i++) to[i] = fcntl(from[i], F_DUPFD_CLOEXEC, 16);
    for (int i = 0; i < 4; i++) dup2(to[i], FILM_SOCKET_FD + i);
    execl(argv[1], argv[1], (char *)0);
    _exit(1);
  }
  close(both[1]);
  conn = both[0];
  say((FilmMessage){.kind = FILM_OPEN, .open = {.size = file.st_size, .blocks = BLOCKS, .sound_frames = FRAMES, .max_width = 8192, .max_height = 4320}});
  FilmMessage m;
  unsigned tracks = 0;
  while (next(&m, 5000) && m.kind == FILM_KIND) {
    tracks++;
    if (m.track_info.type == FILM_AUDIO) printf("track %u %c%c%c\n", m.track_info.stream, (int)(m.track_info.language & 255 ? m.track_info.language & 255 : '-'), (int)(m.track_info.language >> 8 & 255 ? m.track_info.language >> 8 & 255 : '-'), (int)(m.track_info.language >> 16 & 255 ? m.track_info.language >> 16 & 255 : '-'));
    else { unsigned n = m.track_info.width * m.track_info.height * 3 + 65536; say((FilmMessage){.kind = FILM_ROOM, .room = {FILM_POOL_BYTES / n > 8 ? 8 : FILM_POOL_BYTES / n, n}}); }
  }
  if (m.kind != FILM_READY || m.ready.tracks != tracks) { printf("not ready: %u\n", m.kind); return 1; }
  uint64_t run = 0, voice = 0;
  int64_t place = 0;
  int32_t track = -1;
  for (int i = 5, out = 0; i < argc; i++) {
    double wait = 0;
    int again = argv[i][0] == 't', asked = 0;
    unsigned blocks_first = 0;
    if (argv[i][0] == 'w') continue;
    if (i + 1 < argc && argv[i + 1][0] == 'w') wait = atof(argv[i + 1] + 2);
    voice++;
    wanted = 0;
    if (again) {
      track = atoi(argv[i] + 2);
      say((FilmMessage){.kind = FILM_TRACK, .run = run, .track = {voice, place, track}});
      asked = 1;
    } else say((FilmMessage){.kind = FILM_GOAL, .run = ++run, .goal = {.voice = voice, .at_us = atoll(argv[i]), .byte_hint = -1, .show = 1, .track = track}});
    double began = ms(), first = 0;
    char name[4096];
    snprintf(name, sizeof name, "%s.%d", argv[3], out++);
    FILE *f = fopen(name, "wb");
    int64_t from = -1, until = 0, frames = 0;
    unsigned holes = 0, ended = 0;
    while (frames < seconds * 48000 && !ended && (!wait || ms() - began < wait)) {
      if (!next(&m, wait ? 1 : 5000)) { if (wait) continue; break; }
      if (m.kind == FILM_PICTURE) {
        say((FilmMessage){.kind = FILM_FREE, .run = m.run, .release.picture = m.picture.picture});
        if (m.run == run && m.picture.flags & FILM_FINAL) { place = m.picture.at_us; asked = 1; began = ms(); say((FilmMessage){.kind = FILM_SHOW, .run = run}); }
      } else if (m.kind == FILM_SOUND) {
        // Pieces come in order, without a hole in the ring, and never over what wasn't given back.
        assert(m.sound.frames && m.sound.place == heard && m.sound.place % FRAMES + m.sound.frames <= FRAMES);
        if (m.sound.voice == voice) {
          assert(asked);
          if (from < 0) { from = until = m.sound.at_us; first = ms() - began; blocks_first = wanted; }
          if (llabs(m.sound.at_us - until) > 5000) holes++;
          until = m.sound.at_us + m.sound.frames * 1000000LL / 48000;
          frames += m.sound.frames;
          fwrite(ring + m.sound.place % FRAMES * 2, 8, m.sound.frames, f);
        }
        heard += m.sound.frames;
        say((FilmMessage){.kind = FILM_HEARD, .run = m.run, .heard.place = heard});
      } else if (m.kind == FILM_END && m.end.cursor == FILM_AUDIO && m.run == run) ended = 1;
      else if (m.kind == FILM_TROUBLE) { printf("trouble %u %u\n", m.trouble.scope, m.trouble.code); if (m.trouble.scope) return 1; break; }
    }
    fclose(f);
    // picture, first sound, how long, holes, whether it ended, and after how many blocks and ms the first came.
    printf("sound %lld %lld %lld %u %u %u %.1f\n", (long long)place, (long long)from, (long long)frames, holes, ended, blocks_first, first);
  }
  close(conn);
  int status;
  waitpid(pid, &status, 0);
  printf("exit %d\n", WIFEXITED(status) ? WEXITSTATUS(status) : -WTERMSIG(status));
  return 0;
}
