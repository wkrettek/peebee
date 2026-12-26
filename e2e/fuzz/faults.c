// Lets the disk under our server fail. disk.mjs builds this and loads it into the server with LD_PRELOAD.
// The file that FAULTS names holds what fails and how many of 100 calls do, a byte each, and from byte 8 on by how
// many seconds the clock is wrong. A capital letter means
// ffmpeg's calls too, not only the server's.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <dirent.h>
#include <stdio.h>
#include <sys/inotify.h>
#include <sys/mman.h>
#include <sys/sendfile.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
static volatile unsigned char *say;
static unsigned int turn = 1;
static int server;
__attribute__((constructor)) static void begin(void) {
  char exe[4096]; ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1); const char *f = getenv("FAULTS");
  if (n < 0 || !f) return;
  exe[n] = 0; server = strstr(exe, "peebee") != NULL;
  int fd = open(f, O_RDONLY); if (fd < 0) return;
  void *p = mmap(NULL, 16, PROT_READ, MAP_SHARED, fd, 0); close(fd); if (p != MAP_FAILED) say = p;
}
static int now(char what) {
  if (!say || (say[0] | 32) != what || (!server && (say[0] & 32))) return 0;
  unsigned int x = __atomic_add_fetch(&turn, 0x9e3779b9u, __ATOMIC_RELAXED); x ^= x >> 15; x *= 0x85ebca6bu; x ^= x >> 13;
  return x % 100 < say[1];
}
// 'h' hangs what is below the folder that HANGS names, like a network drive whose other end is gone, until something else is said.
static void hang(const char *path) {
  const char *in = getenv("HANGS"); size_t n = in ? strlen(in) : 0;
  if (!n || !now('h') || strncmp(path, in, n)) return;
  static const char stuck[] = "faults: drive blocked\n";
  (void)write(STDERR_FILENO, stuck, sizeof stuck - 1);
  while (say[0] == 'h' || say[0] == 'H') usleep(10000);
}
static void hang_fd(int fd) {
  if (!say || (say[0] | 32) != 'h') return;
  char link[40], path[4096]; snprintf(link, sizeof link, "/proc/self/fd/%d", fd); ssize_t n = readlink(link, path, sizeof path - 1); if (n > 0) { path[n] = 0; hang(path); }
}
// Memory never fails like a disk, so what is in /dev/shm works.
static int file(int fd) { static dev_t memory; struct stat s; if (!memory && stat("/dev/shm", &s) == 0) memory = s.st_dev; return fstat(fd, &s) == 0 && S_ISREG(s.st_mode) && s.st_dev != memory; }
#define REAL(name) static __typeof__(name) *real; if (!real) real = (__typeof__(name) *)dlsym(RTLD_NEXT, #name)
#define FAIL(e) do { errno = (e); return -1; } while (0)
static int writing(int fd) { if (now('s') && file(fd)) usleep(200000); if (now('f') && file(fd)) return ENOSPC; if (now('b') && file(fd)) return EIO; return 0; }
ssize_t pwrite(int fd, const void *b, size_t n, off_t at) { REAL(pwrite); int e = writing(fd); if (e) FAIL(e); return real(fd, b, n, at); }
ssize_t pwrite64(int fd, const void *b, size_t n, off64_t at) { REAL(pwrite64); int e = writing(fd); if (e) FAIL(e); return real(fd, b, n, at); }
ssize_t write(int fd, const void *b, size_t n) { REAL(write); int e = fd > 2 ? writing(fd) : 0; if (e) FAIL(e); return real(fd, b, n); }
int ftruncate(int fd, off_t n) { REAL(ftruncate); int e = writing(fd); if (e) FAIL(e); return real(fd, n); }
int fsync(int fd) { REAL(fsync); if (now('b') && file(fd)) FAIL(EIO); return real(fd); }
int fdatasync(int fd) { REAL(fdatasync); if (now('b') && file(fd)) FAIL(EIO); return real(fd); }
ssize_t pread(int fd, void *b, size_t n, off_t at) { REAL(pread); hang_fd(fd); if (now('r') && file(fd)) FAIL(EIO); return real(fd, b, n, at); }
// The folder that HANGS names passes for a network drive: this adds a line to what the system says is mounted.
static ssize_t mounted(int fd, void *b, size_t n) {
  static __thread int told = -1; const char *in = getenv("HANGS"); char link[40], path[64], line[4200];
  if (!server || !in) return 0;
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd); ssize_t k = readlink(link, path, sizeof path - 1); if (k < 8) return 0;
  path[k] = 0; if (strncmp(path, "/proc/", 6) || strcmp(path + k - 7, "/mounts")) return 0;
  if (told == fd) { told = -1; return 0; }
  size_t m = snprintf(line, sizeof line, "nas:/films %s nfs4 rw 0 0\n", in); if (m > n) return 0;
  told = fd; memcpy(b, line, m); return m;
}
ssize_t read(int fd, void *b, size_t n) { REAL(read); hang_fd(fd); if (now('r') && file(fd)) FAIL(EIO); ssize_t got = real(fd, b, n); return got ? got : mounted(fd, b, n); }
static int opening(const char *p, int flags) {
  if (now('o')) {
    // HARD-1202 needs the scan to hit the fault, not just a read of /proc.
    const char *folder = getenv("FAULTS_FOLDER");
    if (folder && !strcmp(folder, p)) {
      static const char missed[] = "faults: no handle for the library\n";
      (void)write(STDERR_FILENO, missed, sizeof missed - 1);
    }
    return EMFILE;
  }
  if (strncmp(p, "/dev/shm/", 9) && (flags & (O_CREAT | O_WRONLY | O_RDWR)) && now('p')) return EROFS;
  return 0;
}
#define MODE mode_t m = 0; if (flags & (O_CREAT | O_TMPFILE)) { va_list a; va_start(a, flags); m = va_arg(a, mode_t); va_end(a); } hang(p); int e = opening(p, flags); if (e) FAIL(e)
int open(const char *p, int flags, ...) { REAL(open); MODE; return real(p, flags, m); }
int open64(const char *p, int flags, ...) { REAL(open64); MODE; return real(p, flags, m); }
int openat(int d, const char *p, int flags, ...) { REAL(openat); MODE; return real(d, p, flags, m); }
int openat64(int d, const char *p, int flags, ...) { REAL(openat64); MODE; return real(d, p, flags, m); }
int accept(int fd, struct sockaddr *a, socklen_t *n) { REAL(accept); if (now('o')) FAIL(EMFILE); return real(fd, a, n); }
int accept4(int fd, struct sockaddr *a, socklen_t *n, int flags) { REAL(accept4); if (now('o')) FAIL(EMFILE); return real(fd, a, n, flags); }
ssize_t sendfile(int to, int fd, off_t *at, size_t n) { REAL(sendfile); hang_fd(fd); return real(to, fd, at, n); }
ssize_t sendfile64(int to, int fd, off64_t *at, size_t n) { REAL(sendfile64); hang_fd(fd); return real(to, fd, at, n); }
int stat(const char *p, struct stat *s) { REAL(stat); hang(p); return real(p, s); }
int lstat(const char *p, struct stat *s) { REAL(lstat); hang(p); return real(p, s); }
int fstatat(int d, const char *p, struct stat *s, int flags) { REAL(fstatat); hang(p); return real(d, p, s, flags); }
int statx(int d, const char *restrict p, int flags, unsigned int mask, struct statx *restrict s) { REAL(statx); hang(p); return real(d, p, flags, mask, s); }
int access(const char *p, int m) { REAL(access); hang(p); return real(p, m); }
DIR *opendir(const char *p) { REAL(opendir); hang(p); return real(p); }
int clock_gettime(clockid_t id, struct timespec *t) { REAL(clock_gettime); int r = real(id, t); if (!r && say && server && id == CLOCK_REALTIME) t->tv_sec += *(volatile long long *)(say + 8); return r; }
int inotify_add_watch(int fd, const char *p, uint32_t mask) { REAL(inotify_add_watch); hang(p); if (now('w')) FAIL(ENOSPC); return real(fd, p, mask); }
int inotify_init1(int flags) { REAL(inotify_init1); if (now('w')) FAIL(EMFILE); return real(flags); }
