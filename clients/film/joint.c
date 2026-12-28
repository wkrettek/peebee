// The app's end of the joint to the film helper: shared memory, the socket, and starting and ending the helper.
// Nothing here waits, and nothing here believes the helper. What the messages mean is in `film.h` and `message.blood`.
//
// The helper gets four descriptors: 3 the socket, 4 the film's blocks, 5 the pictures, 6 the sound ring.
#define _GNU_SOURCE
#include "film.h"
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif
#ifndef F_SEAL_FUTURE_WRITE
#define F_SEAL_FUTURE_WRITE 0x10
#endif

typedef struct { int fd; unsigned char *at; size_t size; } Memory;
typedef struct {
  Memory film, pictures, sound;
  int sock;
  pid_t pid;
#ifdef __APPLE__
  uint8_t record[FILM_BYTES];
  size_t taken;
#endif
} Joint;

static void drop(Memory *m) {
  if (m->at) munmap(m->at, m->size);
  if (m->fd >= 0) close(m->fd);
  *m = (Memory){-1, 0, 0};
}
// `mine`: only the app may write, also after the helper opened it anew. Otherwise only the helper needs to.
static int make(Memory *m, const char *name, size_t size, int mine) {
#ifdef __APPLE__
  char key[32];
  snprintf(key, sizeof key, "/%s-%08x", name, arc4random());
  int fd = shm_open(key, O_RDWR | O_CREAT | O_EXCL, 0600);
  if (fd < 0) return -1;
  // Darwin has no seals. Give the helper only a read descriptor for the film.
  int child = mine ? shm_open(key, O_RDONLY, 0) : fd;
  if (shm_unlink(key) || child < 0 || ftruncate(fd, (off_t)size)) {
    if (mine && child >= 0) close(child);
    close(fd);
    return -1;
  }
  *m = (Memory){child, 0, size};
  void *at = mmap(0, size, mine ? PROT_READ | PROT_WRITE : PROT_READ, MAP_SHARED, fd, 0);
  if (mine) close(fd);
#else
  *m = (Memory){memfd_create(name, MFD_CLOEXEC | MFD_ALLOW_SEALING), 0, size};
  if (m->fd < 0 || ftruncate(m->fd, (off_t)size) < 0) return drop(m), -1;
  void *at = mmap(0, size, mine ? PROT_READ | PROT_WRITE : PROT_READ, MAP_SHARED, m->fd, 0);
#endif
  if (at == MAP_FAILED) return drop(m), -1;
  m->at = at;
#ifndef __APPLE__
  if (fcntl(m->fd, F_ADD_SEALS, F_SEAL_SHRINK | F_SEAL_GROW | (mine ? F_SEAL_FUTURE_WRITE : 0) | F_SEAL_SEAL) < 0) return drop(m), -1;
#endif
  return 0;
}

uint64_t peebee_joint_new(uint64_t blocks) {
  if (blocks < 1 || blocks > 65536) return 0;
  Joint *j = calloc(1, sizeof *j);
  if (!j) return 0;
  j->sock = j->film.fd = j->pictures.fd = j->sound.fd = -1;
  if (make(&j->film, "peebee-film", blocks * FILM_BLOCK_BYTES, 1) < 0) return free(j), 0;
  return (uint64_t)(uintptr_t)j;
}
#define J ((Joint *)(uintptr_t)h)

// Ends the helper for good. Nothing of it is left when this returns.
void peebee_joint_stop(uint64_t h) {
  if (J->sock >= 0) close(J->sock);
  J->sock = -1;
  if (J->pid > 0) {
    kill(J->pid, SIGKILL);
    while (waitpid(J->pid, 0, 0) < 0 && errno == EINTR) {}
  }
  J->pid = 0;
  drop(&J->pictures);
  drop(&J->sound);
}
void peebee_joint_free(uint64_t h) {
  peebee_joint_stop(h);
  drop(&J->film);
  free(J);
}

// Starts a helper with new memory for pictures and sound. The film's stays. Has to be called by a thread that lives as
// long as the helper should, because the helper ends with it. 0, or -1.
int64_t peebee_joint_start(uint64_t h, const uint8_t *path, size_t n, uint64_t room, uint64_t frames) {
  char name[4096], *args[] = {name, 0}, *none[] = {0};
  int both[2], give[4] = {-1, -1, -1, -1}, bad = 0;
  if (n < 1 || n >= sizeof name || room < 1 || room > 1u << 30 || frames < 1 || frames > 48000 * 60) return -1;
  memcpy(name, path, n);
  name[n] = 0;
#ifdef __APPLE__
  if (!strcmp(name, "peebee-film")) {
    char executable[4096];
    uint32_t length = sizeof executable;
    if (_NSGetExecutablePath(executable, &length) || !realpath(executable, name)) return -1;
    strrchr(name, '/')[1] = 0;
    if (strlcat(name, "peebee-film", sizeof name) >= sizeof name) return -1;
  }
#endif
  peebee_joint_stop(h);
  if (make(&J->pictures, "peebee-pictures", room, 0) < 0 || make(&J->sound, "peebee-sound", frames * 8, 0) < 0) return peebee_joint_stop(h), -1;
#ifdef __APPLE__
  J->taken = 0;
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, both) < 0) return peebee_joint_stop(h), -1;
  // Darwin may block a send on a full local stream even with MSG_DONTWAIT.
  bad |= fcntl(both[0], F_SETFL, O_NONBLOCK);
  for (int i = 0; i < 2; i++) bad |= fcntl(both[i], F_SETFD, FD_CLOEXEC);
  // Darwin has room for 64 messages. The helper says up to 260 while the window stands still, and gives up after 2 s.
  const int bytes = 1 << 16;
  for (int i = 0; i < 2; i++) bad |= setsockopt(both[i], SOL_SOCKET, SO_SNDBUF, &bytes, sizeof bytes) | setsockopt(both[i], SOL_SOCKET, SO_RCVBUF, &bytes, sizeof bytes);
#else
  if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, both) < 0) return peebee_joint_stop(h), -1;
#endif
  J->sock = both[0];
  // First out of the way of the numbers that they get.
  const int from[4] = {both[1], J->film.fd, J->pictures.fd, J->sound.fd};
  posix_spawn_file_actions_t what;
  posix_spawnattr_t how;
  posix_spawn_file_actions_init(&what);
  posix_spawnattr_init(&how);
  for (int i = 0; i < 3; i++) bad |= posix_spawn_file_actions_addopen(&what, i, "/dev/null", i ? O_WRONLY : O_RDONLY, 0);
  for (int i = 0; i < 4; i++) {
    give[i] = fcntl(from[i], F_DUPFD_CLOEXEC, 16);
    bad |= give[i] < 0 || posix_spawn_file_actions_adddup2(&what, give[i], 3 + i);
  }
  short flags = POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF;
#ifdef __APPLE__
  flags |= POSIX_SPAWN_CLOEXEC_DEFAULT;
#else
  bad |= posix_spawn_file_actions_addclosefrom_np(&what, 7);
#endif
  // It starts without what the window blocked or ignored.
  sigset_t set;
  sigemptyset(&set);
  posix_spawnattr_setsigmask(&how, &set);
  sigaddset(&set, SIGPIPE);
  posix_spawnattr_setsigdefault(&how, &set);
  bad |= posix_spawnattr_setflags(&how, flags);
  pid_t pid = 0;
  if (!bad) bad = posix_spawn(&pid, name, &what, &how, args, none);
  posix_spawn_file_actions_destroy(&what);
  posix_spawnattr_destroy(&how);
  for (int i = 0; i < 4; i++) if (give[i] >= 0) close(give[i]);
  close(both[1]);
  if (bad) return peebee_joint_stop(h), -1;
  J->pid = pid;
  return 0;
}

int64_t peebee_joint_socket(uint64_t h) { return J->sock; }
int64_t peebee_joint_pid(uint64_t h) { return J->pid; }
// 1 sent, 0 no room now, -1 the helper is gone.
int64_t peebee_joint_send(uint64_t h, const uint8_t *what, size_t n) {
  for (;;) {
    ssize_t k = send(J->sock, what, n, MSG_DONTWAIT | MSG_NOSIGNAL);
    if (k == (ssize_t)n) return 1;
    if (k > 0) shutdown(J->sock, SHUT_WR);
    if (k < 0 && errno == EINTR) continue;
    return k < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) ? 0 : -1;
  }
}
// The real length of the message, which may be more than there is room for, 0 if there is none now, -1 if the helper is
// gone. A plain `recv` has no room for descriptors, so none can be slipped in.
int64_t peebee_joint_receive(uint64_t h, uint8_t *into, size_t n) {
  int reset = 0;
  for (;;) {
#ifdef __APPLE__
    if (n != FILM_BYTES) return -1;
    ssize_t k = recv(J->sock, J->record + J->taken, n - J->taken, MSG_DONTWAIT);
    if (k > 0) {
      J->taken += k;
      if (J->taken < n) continue;
      memcpy(into, J->record, n);
      J->taken = 0;
      return n;
    }
#else
    ssize_t k = recv(J->sock, into, n, MSG_DONTWAIT | MSG_TRUNC);
    if (k > 0) return k;
#endif
    if (k < 0 && errno == EINTR) continue;
    // Said once if it ended with something of ours unread. What it said before that still lies here.
    if (k < 0 && errno == ECONNRESET && !reset++) continue;
    return k < 0 && (errno == EAGAIN || errno == EWOULDBLOCK) ? 0 : -1;
  }
}
// Writes a part of a block. 0, or -1 if it doesn't fit.
int64_t peebee_joint_put(uint64_t h, uint64_t slot, uint64_t at, const uint8_t *what, size_t n) {
  if (slot >= J->film.size / FILM_BLOCK_BYTES || at > FILM_BLOCK_BYTES || n > FILM_BLOCK_BYTES - at) return -1;
  memcpy(J->film.at + slot * FILM_BLOCK_BYTES + at, what, n);
  return 0;
}
// Copies sound out of the ring, which goes round. 0, or -1 if it is more than there is.
int64_t peebee_joint_sound(uint64_t h, uint64_t place, float *into, size_t n) {
  const size_t all = J->sound.size / 8;
  if (!J->sound.at || n / 2 > all) return -1;
  const size_t at = place % all, first = n / 2 < all - at ? n / 2 : all - at;
  memcpy(into, J->sound.at + at * 8, first * 8);
  memcpy(into + first * 2, J->sound.at, (n / 2 - first) * 8);
  return 0;
}
uint64_t peebee_joint_pictures(uint64_t h) { return (uint64_t)(uintptr_t)J->pictures.at; }
// Copies out of the pictures. 0, or -1 if that isn't inside.
int64_t peebee_joint_look(uint64_t h, uint64_t at, uint8_t *into, size_t n) {
  if (!J->pictures.at || at > J->pictures.size || n > J->pictures.size - at) return -1;
  memcpy(into, J->pictures.at + at, n);
  return 0;
}
