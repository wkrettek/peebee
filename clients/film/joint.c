// The app's end of the joint to the film decoder: shared memory, the socket, and starting and ending the decoder.
// Nothing here waits, and nothing here believes the decoder. What the messages mean is in `film.h` and `message.blood`.
//
// The decoder gets four descriptors: 3 the socket, 4 the film's blocks, 5 the pictures, 6 the sound ring.
// In peebee-client, the minimal pure-C decoder ELF is embedded in .rodata and launched via sealed memfd_create +
// posix_spawn("/proc/<pid>/fd/<fd>") (with execveat fallback if /proc is unavailable), and an automatic 0500
// byte-verified content-addressed cache-file fallback if vm.memfd_noexec=2 or a confined LSM blocks memfd execution.
#define _GNU_SOURCE
#include "film.h"
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/wait.h>
#include <unistd.h>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#else
#include <sys/syscall.h>
#ifndef F_SEAL_FUTURE_WRITE
#define F_SEAL_FUTURE_WRITE 0x10
#endif
#ifndef F_SEAL_EXEC
#define F_SEAL_EXEC 0x0020
#endif
#ifndef MFD_EXEC
#define MFD_EXEC 0x0010U
#endif
#ifndef CLOSE_RANGE_CLOEXEC
#define CLOSE_RANGE_CLOEXEC (1U << 2)
#endif
#ifndef AT_EMPTY_PATH
#define AT_EMPTY_PATH 0x1000
#endif
#ifndef ST_NOEXEC
#define ST_NOEXEC 8
#endif

extern char **environ;
__attribute__((weak)) extern const unsigned char peebee_decoder_start[];
__attribute__((weak)) extern const unsigned char peebee_decoder_end[];
#endif

typedef struct { int fd; unsigned char *at; size_t size; } Memory;
typedef struct {
  Memory film, pictures, sound;
  // Held while the film's blocks are written or replaced. Any thread may write them.
  pthread_mutex_t writes;
  int sock;
  pid_t pid;
#ifdef __APPLE__
  uint8_t record[FILM_BYTES];
  size_t taken;
#endif
} Joint;

#ifdef __linux__
static pthread_mutex_t embed_lock = PTHREAD_MUTEX_INITIALIZER;
static int embed_memfd = -1;
static int embed_memfd_blocked = 0;
static char embed_cache_path[4096];

static size_t embedded_blob(const unsigned char **out) {
  if (!peebee_decoder_start || !peebee_decoder_end || &peebee_decoder_end[0] <= &peebee_decoder_start[0]) return 0;
  *out = peebee_decoder_start;
  return (size_t)(peebee_decoder_end - peebee_decoder_start);
}

static int write_all(int fd, const unsigned char *data, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = write(fd, data + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    off += (size_t)n;
  }
  return 0;
}

static int file_matches_blob(const char *path, const unsigned char *data, size_t len) {
  int fd = open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return 0;
  struct stat st;
  if (fstat(fd, &st) < 0 || !S_ISREG(st.st_mode) || st.st_uid != getuid() ||
      (st.st_mode & 0022) != 0 || (st.st_mode & 0100) == 0 || (size_t)st.st_size != len) {
    close(fd);
    return 0;
  }
  unsigned char buf[65536];
  size_t off = 0;
  while (off < len) {
    size_t want = len - off < sizeof buf ? len - off : sizeof buf;
    ssize_t n = read(fd, buf, want);
    if (n < 0) {
      if (errno == EINTR) continue;
      close(fd);
      return 0;
    }
    if (n == 0 || memcmp(buf, data + off, (size_t)n) != 0) {
      close(fd);
      return 0;
    }
    off += (size_t)n;
  }
  close(fd);
  return 1;
}

/* Returns a caller-owned O_CLOEXEC dup of the sealed memfd, or -1 if unavailable/blocked. */
static int prepare_memfd_dup(void) {
  pthread_mutex_lock(&embed_lock);
  if (embed_memfd_blocked) {
    pthread_mutex_unlock(&embed_lock);
    return -1;
  }
  if (embed_memfd < 0) {
    /* Test hook to exercise the cache-file fallback without root sysctl vm.memfd_noexec=2. */
    const char *no_memfd = getenv("PEEBEE_DECODER_NO_MEMFD");
    if (no_memfd && no_memfd[0] == '1') {
      embed_memfd_blocked = 1;
      pthread_mutex_unlock(&embed_lock);
      return -1;
    }
    const unsigned char *data = NULL;
    size_t len = embedded_blob(&data);
    if (!len) {
      pthread_mutex_unlock(&embed_lock);
      return -1;
    }
    int fd = memfd_create("peebee-decode", MFD_CLOEXEC | MFD_ALLOW_SEALING | MFD_EXEC);
    if (fd < 0 && errno == EINVAL) fd = memfd_create("peebee-decode", MFD_CLOEXEC | MFD_ALLOW_SEALING);
    if (fd < 0) {
      if (errno == EACCES || errno == EPERM || errno == ENOSYS) embed_memfd_blocked = 1;
      pthread_mutex_unlock(&embed_lock);
      return -1;
    }
    if (write_all(fd, data, len) < 0) { close(fd); pthread_mutex_unlock(&embed_lock); return -1; }
    unsigned int base_seals = F_SEAL_WRITE | F_SEAL_SHRINK | F_SEAL_GROW;
    if (fcntl(fd, F_ADD_SEALS, base_seals) < 0) { close(fd); pthread_mutex_unlock(&embed_lock); return -1; }
    /* Best-effort F_SEAL_EXEC on Linux 6.3+, then lock all seals permanently. */
    (void)fcntl(fd, F_ADD_SEALS, F_SEAL_EXEC);
    if (fcntl(fd, F_ADD_SEALS, F_SEAL_SEAL) < 0) { close(fd); pthread_mutex_unlock(&embed_lock); return -1; }
    /* Reopen O_RDONLY|O_CLOEXEC to avoid ETXTBSY across kernel versions. */
    char proc[64];
    snprintf(proc, sizeof proc, "/proc/self/fd/%d", fd);
    int ro = open(proc, O_RDONLY | O_CLOEXEC);
    if (ro >= 0) {
      close(fd);
      fd = ro;
    }
    embed_memfd = fd;
  }
  int dup_fd = fcntl(embed_memfd, F_DUPFD_CLOEXEC, 16);
  pthread_mutex_unlock(&embed_lock);
  return dup_fd;
}

static void mark_memfd_blocked(void) {
  pthread_mutex_lock(&embed_lock);
  embed_memfd_blocked = 1;
  if (embed_memfd >= 0) {
    close(embed_memfd);
    embed_memfd = -1;
  }
  pthread_mutex_unlock(&embed_lock);
}

static uint64_t fnv64(const unsigned char *data, size_t len, uint64_t seed) {
  uint64_t h = seed;
  for (size_t i = 0; i < len; i++) {
    h ^= data[i];
    h *= 1099511628211ULL;
  }
  return h;
}

static int prepare_in_dir(const char *dir, const unsigned char *data, size_t len, const char *tag, char out[4096]) {
  struct stat st;
  if (mkdir(dir, 0700) < 0 && errno != EEXIST) return -1;
  if (lstat(dir, &st) < 0 || !S_ISDIR(st.st_mode) || st.st_uid != getuid() || (st.st_mode & 0022) != 0) return -1;
  struct statvfs vfs;
  if (statvfs(dir, &vfs) == 0 && (vfs.f_flag & ST_NOEXEC)) return -1;
  char dest[4096], tmp[4096];
  if (snprintf(dest, sizeof dest, "%s/peebee-decode-%s", dir, tag) >= (int)sizeof dest) return -1;
  if (file_matches_blob(dest, data, len)) {
    memcpy(out, dest, sizeof dest);
    return 0;
  }
  if (snprintf(tmp, sizeof tmp, "%s/.peebee-decode-XXXXXX", dir) >= (int)sizeof tmp) return -1;
  int fd = mkostemp(tmp, O_CLOEXEC);
  if (fd < 0) return -1;
  int ok = write_all(fd, data, len) == 0 && fchmod(fd, 0500) == 0;
  close(fd);
  if (!ok || rename(tmp, dest) < 0) {
    (void)unlink(tmp);
    return -1;
  }
  /* Best-effort prune of stale peebee-decode-* versions from earlier upgrades.
   * Safe while older instances run because Linux keeps unlinked inodes alive. */
  char keep[64];
  snprintf(keep, sizeof keep, "peebee-decode-%s", tag);
  DIR *d = opendir(dir);
  if (d) {
    for (struct dirent *e; (e = readdir(d)); ) {
      if (strncmp(e->d_name, "peebee-decode-", 14) != 0 || strcmp(e->d_name, keep) == 0) continue;
      (void)unlinkat(dirfd(d), e->d_name, 0);
    }
    closedir(d);
  }
  memcpy(out, dest, sizeof dest);
  return 0;
}

/* Fills candidate cache directories in preference order; returns count (0..4). */
static int cache_candidate_dirs(char dirs[4][4096]) {
  int n = 0;
  const char *xdg_rt = getenv("XDG_RUNTIME_DIR");
  if (xdg_rt && xdg_rt[0] == '/' && snprintf(dirs[n], 4096, "%s/peebee", xdg_rt) < 4096) n++;
  const char *xdg_cache = getenv("XDG_CACHE_HOME");
  if (xdg_cache && xdg_cache[0] == '/' && snprintf(dirs[n], 4096, "%s/peebee", xdg_cache) < 4096) n++;
  const char *home = getenv("HOME");
  if (home && home[0] == '/') {
    char cache[4096];
    if (snprintf(cache, sizeof cache, "%s/.cache", home) < (int)sizeof cache) (void)mkdir(cache, 0700);
    if (snprintf(dirs[n], 4096, "%s/.cache/peebee", home) < 4096) n++;
  }
  if (snprintf(dirs[n], 4096, "/tmp/peebee-%u", (unsigned)getuid()) < 4096) n++;
  return n;
}
#endif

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
  if (shm_unlink(key) || child < 0 || fcntl(fd, F_SETFD, FD_CLOEXEC) < 0 ||
      (mine && fcntl(child, F_SETFD, FD_CLOEXEC) < 0) || ftruncate(fd, (off_t)size)) {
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
  pthread_mutex_init(&j->writes, 0);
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
// The film's blocks are empty again and take no memory.
void peebee_joint_clear(uint64_t h) {
  Memory fresh;
  if (make(&fresh, "peebee-film", J->film.size, 1) < 0) return;
  pthread_mutex_lock(&J->writes);
  Memory old = J->film;
  J->film = fresh;
  pthread_mutex_unlock(&J->writes);
  drop(&old);
}
void peebee_joint_free(uint64_t h) {
  peebee_joint_stop(h);
  drop(&J->film);
  pthread_mutex_destroy(&J->writes);
  free(J);
}

static int spawn_path_with_fds(Joint *j, const char *path, char *const args[], int both1, int *spawn_err) {
  int give[4] = {-1, -1, -1, -1}, bad = 0;
  const int from[4] = {both1, j->film.fd, j->pictures.fd, j->sound.fd};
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
  char *none[] = {0};
  pid_t pid = 0;
  int rc = bad ? EIO : posix_spawn(&pid, path, &what, &how, args, none);
  posix_spawn_file_actions_destroy(&what);
  posix_spawnattr_destroy(&how);
  for (int i = 0; i < 4; i++) if (give[i] >= 0) close(give[i]);
  if (rc != 0) {
    if (spawn_err) *spawn_err = rc;
    return -1;
  }
  j->pid = pid;
  return 0;
}

#ifdef __linux__
/* Fallback memfd spawn via fork+execveat when /proc/<pid>/fd is unavailable (e.g. hidepid or no /proc). */
static int spawn_memfd_execveat(Joint *j, int exec_fd, char *const args[], int both1, int *exec_err) {
  int give[4] = {-1, -1, -1, -1}, errpipe[2] = {-1, -1};
  int child_exec = -1, child_err = -1;
  const int from[4] = {both1, j->film.fd, j->pictures.fd, j->sound.fd};
  struct rlimit rl;
  long max_fd = 4096;
  if (getrlimit(RLIMIT_NOFILE, &rl) == 0 && rl.rlim_cur > 0)
    max_fd = rl.rlim_cur < 1048576 ? (long)rl.rlim_cur : 1048576;
  if (pipe2(errpipe, O_CLOEXEC) < 0) return -1;
  for (int i = 0; i < 4; i++) {
    give[i] = fcntl(from[i], F_DUPFD_CLOEXEC, 16);
    if (give[i] < 0) goto fail;
  }
  child_exec = fcntl(exec_fd, F_DUPFD_CLOEXEC, 16);
  child_err = fcntl(errpipe[1], F_DUPFD_CLOEXEC, 16);
  if (child_exec < 0 || child_err < 0) goto fail;

  pid_t pid = fork();
  if (pid < 0) goto fail;
  if (pid == 0) {
    /* Async-signal-safe syscalls only between fork() and execveat(). */
    sigset_t empty;
    sigemptyset(&empty);
    sigprocmask(SIG_SETMASK, &empty, NULL);
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = SIG_DFL;
    sigaction(SIGPIPE, &sa, NULL);

    int devnull_r = open("/dev/null", O_RDONLY);
    int devnull_w = open("/dev/null", O_WRONLY);
    if (devnull_r < 0 || devnull_w < 0) {
      int e = errno;
      if (write(child_err, &e, sizeof e) < 0) {}
      _exit(127);
    }
    if (dup2(devnull_r, 0) < 0 || dup2(devnull_w, 1) < 0 || dup2(devnull_w, 2) < 0) {
      int e = errno;
      if (write(child_err, &e, sizeof e) < 0) {}
      _exit(127);
    }
    for (int i = 0; i < 4; i++) {
      if (dup2(give[i], 3 + i) < 0) {
        int e = errno;
        if (write(child_err, &e, sizeof e) < 0) {}
        _exit(127);
      }
    }
    /* Mark every fd >= 7 O_CLOEXEC so execveat atomically closes child_exec, child_err, and all others. */
    if (syscall(SYS_close_range, 7U, ~0U, CLOSE_RANGE_CLOEXEC) < 0) {
      for (long fd = 7; fd < max_fd; fd++) {
        if (fd != child_exec && fd != child_err) (void)close((int)fd);
      }
    }
    char *none[] = {0};
    syscall(SYS_execveat, child_exec, "", args, none, AT_EMPTY_PATH);
    int e = errno;
    if (write(child_err, &e, sizeof e) < 0) {}
    _exit(127);
  }

  for (int i = 0; i < 4; i++) close(give[i]);
  close(child_exec);
  close(child_err);
  close(errpipe[1]);
  int e = 0;
  ssize_t got = 0;
  while ((got = read(errpipe[0], &e, sizeof e)) < 0 && errno == EINTR) {}
  close(errpipe[0]);
  if (got == 0) {
    j->pid = pid;
    return 0;
  }
  while (waitpid(pid, 0, 0) < 0 && errno == EINTR) {}
  if (exec_err) *exec_err = got == (ssize_t)sizeof e ? e : EIO;
  return -1;

fail:
  for (int i = 0; i < 4; i++) if (give[i] >= 0) close(give[i]);
  if (child_exec >= 0) close(child_exec);
  if (child_err >= 0) close(child_err);
  if (errpipe[0] >= 0) close(errpipe[0]);
  if (errpipe[1] >= 0) close(errpipe[1]);
  return -1;
}

static int spawn_from_cache(Joint *j, char *const args[], int both1) {
  const unsigned char *data = NULL;
  size_t len = embedded_blob(&data);
  if (!len) return -1;

  /* Fast path: reuse cached path if it still matches our embedded blob. */
  char cached[4096] = {0};
  pthread_mutex_lock(&embed_lock);
  if (embed_cache_path[0]) memcpy(cached, embed_cache_path, sizeof cached);
  pthread_mutex_unlock(&embed_lock);
  if (cached[0]) {
    if (file_matches_blob(cached, data, len) && spawn_path_with_fds(j, cached, args, both1, NULL) == 0) return 0;
    pthread_mutex_lock(&embed_lock);
    if (strcmp(embed_cache_path, cached) == 0) embed_cache_path[0] = 0;
    pthread_mutex_unlock(&embed_lock);
  }

  char tag[33];
  snprintf(tag, sizeof tag, "%016llx%016llx",
           (unsigned long long)fnv64(data, len, 14695981039346656037ULL),
           (unsigned long long)fnv64(data, len, 7809847782465536322ULL));
  char dirs[4][4096];
  int ndirs = cache_candidate_dirs(dirs);
  for (int i = 0; i < ndirs; i++) {
    char candidate[4096];
    pthread_mutex_lock(&embed_lock);
    int ok = prepare_in_dir(dirs[i], data, len, tag, candidate);
    pthread_mutex_unlock(&embed_lock);
    if (ok != 0) continue;
    if (spawn_path_with_fds(j, candidate, args, both1, NULL) == 0) {
      pthread_mutex_lock(&embed_lock);
      memcpy(embed_cache_path, candidate, sizeof embed_cache_path);
      pthread_mutex_unlock(&embed_lock);
      return 0;
    }
  }
  return -1;
}
#endif

// Starts an external helper path with new memory for pictures and sound. The film's stays. 0, or -1.
int64_t peebee_joint_start(uint64_t h, const uint8_t *path, size_t n, uint64_t room, uint64_t frames) {
  char name[4096], *args[] = {name, 0};
  int both[2];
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
  int bad = fcntl(both[0], F_SETFL, O_NONBLOCK);
  // It has room for 64 messages. The helper says up to 260 while the window stands still, and gives up after 2 s.
  const int bytes = 1 << 16;
  for (int i = 0; i < 2; i++) bad |= fcntl(both[i], F_SETFD, FD_CLOEXEC) | setsockopt(both[i], SOL_SOCKET, SO_SNDBUF, &bytes, sizeof bytes) | setsockopt(both[i], SOL_SOCKET, SO_RCVBUF, &bytes, sizeof bytes);
  if (bad) {
    close(both[0]);
    close(both[1]);
    return peebee_joint_stop(h), -1;
  }
#else
  if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, both) < 0) return peebee_joint_stop(h), -1;
#endif
  J->sock = both[0];
  int rc = spawn_path_with_fds(J, name, args, both[1], NULL);
  close(both[1]);
  if (rc < 0) return peebee_joint_stop(h), -1;
  return 0;
}

#ifdef __linux__
// Starts the embedded sandboxed decoder (chip == 0: CPU-only strict seccomp; chip != 0: VA-API + CPU fallback).
int64_t peebee_joint_start_embedded(uint64_t h, int64_t chip, uint64_t room, uint64_t frames) {
  int both[2];
  if (room < 1 || room > 1u << 30 || frames < 1 || frames > 48000 * 60) return -1;
  peebee_joint_stop(h);
  if (make(&J->pictures, "peebee-pictures", room, 0) < 0 || make(&J->sound, "peebee-sound", frames * 8, 0) < 0) return peebee_joint_stop(h), -1;
  if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, both) < 0) return peebee_joint_stop(h), -1;
  J->sock = both[0];

  char *args[3] = {"peebee-decode", chip ? "--chip" : NULL, NULL};
  int fd = prepare_memfd_dup();
  int rc = -1, exec_err = 0;
  if (fd >= 0) {
    /* Primary: posix_spawn on /proc/<parent pid>/fd/<fd> avoids copying GPU page tables via vfork. */
    char proc_fd[64];
    snprintf(proc_fd, sizeof proc_fd, "/proc/%ld/fd/%d", (long)getpid(), fd);
    rc = spawn_path_with_fds(J, proc_fd, args, both[1], &exec_err);
    /* If /proc is unavailable or restricted, retry directly via execveat(AT_EMPTY_PATH). */
    if (rc < 0 && exec_err != EACCES && exec_err != EPERM) {
      exec_err = 0;
      rc = spawn_memfd_execveat(J, fd, args, both[1], &exec_err);
    }
    close(fd);
    if (rc < 0 && (exec_err == EACCES || exec_err == EPERM || exec_err == ENOSYS || exec_err == EINVAL))
      mark_memfd_blocked();
  }
  if (rc < 0 && (fd < 0 || exec_err == EACCES || exec_err == EPERM || exec_err == ENOSYS || exec_err == EINVAL)) {
    rc = spawn_from_cache(J, args, both[1]);
  }
  close(both[1]);
  if (rc < 0) return peebee_joint_stop(h), -1;
  return 0;
}

// Replaces the current process with the embedded decoder ELF (used for --decode, --kinds, --check-chip).
// Preserves environ and open descriptors (3..6 for --decode, 0..2 for --kinds/--check-chip).
// mode: 0 = CPU decode, 1 = --chip decode, 2 = --kinds, 3 = --check-chip [arg1 [arg2]].
int64_t peebee_joint_exec_embedded(int64_t mode, const uint8_t *arg1, size_t n1, const uint8_t *arg2, size_t n2) {
  char a1[4096], a2[4096];
  char *args[5] = {"peebee-decode", NULL, NULL, NULL, NULL};
  if (mode == 1) args[1] = "--chip";
  else if (mode == 2) args[1] = "--kinds";
  else if (mode == 3) {
    args[1] = "--check-chip";
    if (n1 > 0 && n1 < sizeof a1) {
      memcpy(a1, arg1, n1);
      a1[n1] = 0;
      args[2] = a1;
      if (n2 > 0 && n2 < sizeof a2) {
        memcpy(a2, arg2, n2);
        a2[n2] = 0;
        args[3] = a2;
      }
    }
  } else if (mode != 0) return -1;

  int fd = prepare_memfd_dup();
  if (fd >= 0) {
    syscall(SYS_execveat, fd, "", args, environ, AT_EMPTY_PATH);
    int e = errno;
    close(fd);
    if (e != EACCES && e != EPERM && e != ENOSYS && e != EINVAL) return -1;
    mark_memfd_blocked();
  }

  const unsigned char *data = NULL;
  size_t len = embedded_blob(&data);
  if (!len) return -1;
  char tag[33];
  snprintf(tag, sizeof tag, "%016llx%016llx",
           (unsigned long long)fnv64(data, len, 14695981039346656037ULL),
           (unsigned long long)fnv64(data, len, 7809847782465536322ULL));
  char dirs[4][4096];
  int ndirs = cache_candidate_dirs(dirs);
  for (int i = 0; i < ndirs; i++) {
    char candidate[4096];
    pthread_mutex_lock(&embed_lock);
    int ok = prepare_in_dir(dirs[i], data, len, tag, candidate);
    pthread_mutex_unlock(&embed_lock);
    if (ok != 0) continue;
    execv(candidate, args);
  }
  return -1;
}

// Returns 1 if descriptors 3..6 match the inherited decoder socket + shared memory contract.
int64_t peebee_joint_is_decoder_fds(void) {
  int type = 0, domain = 0;
  socklen_t len = sizeof type;
  if (getsockopt(FILM_SOCKET_FD, SOL_SOCKET, SO_TYPE, &type, &len) < 0 || type != SOCK_SEQPACKET) return 0;
  len = sizeof domain;
  if (getsockopt(FILM_SOCKET_FD, SOL_SOCKET, SO_DOMAIN, &domain, &len) < 0 || domain != AF_UNIX) return 0;
  struct stat st;
  if (fstat(FILM_BLOCKS_FD, &st) < 0 || !S_ISREG(st.st_mode)) return 0;
  if (fstat(FILM_PICTURES_FD, &st) < 0 || !S_ISREG(st.st_mode)) return 0;
  if (fstat(FILM_SOUND_FD, &st) < 0 || !S_ISREG(st.st_mode)) return 0;
  return 1;
}
#endif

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
  pthread_mutex_lock(&J->writes);
  const int fits = slot < J->film.size / FILM_BLOCK_BYTES && at <= FILM_BLOCK_BYTES && n <= FILM_BLOCK_BYTES - at;
  if (fits && n) memcpy(J->film.at + slot * FILM_BLOCK_BYTES + at, what, n);
  pthread_mutex_unlock(&J->writes);
  return fits ? 0 : -1;
}
// Copies sound out of the ring, which goes round. 0, or -1 if it is more than there is.
int64_t peebee_joint_sound(uint64_t h, uint64_t place, float *into, size_t n) {
  const size_t all = J->sound.size / 8;
  if (!J->sound.at || !all || n / 2 > all) return -1;
  const size_t at = place % all, frames = n / 2, first = frames < all - at ? frames : all - at;
  if (first) memcpy(into, J->sound.at + at * 8, first * 8);
  if (frames > first) memcpy(into + first * 2, J->sound.at, (frames - first) * 8);
  return 0;
}
uint64_t peebee_joint_pictures(uint64_t h) { return (uint64_t)(uintptr_t)J->pictures.at; }
// Copies out of the pictures. 0, or -1 if that isn't inside.
int64_t peebee_joint_look(uint64_t h, uint64_t at, uint8_t *into, size_t n) {
  if (!J->pictures.at || at > J->pictures.size || n > J->pictures.size - at) return -1;
  if (n) memcpy(into, J->pictures.at + at, n);
  return 0;
}
