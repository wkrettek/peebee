/* Count successful regular-file reads by a local benchmark server. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

static int log_fd = -1;
static ssize_t (*next_read)(int, void *, size_t);
static ssize_t (*next_pread)(int, void *, size_t, off_t);

__attribute__((constructor)) static void open_log(void) {
    next_read = dlsym(RTLD_NEXT, "read");
    next_pread = dlsym(RTLD_NEXT, "pread");
    const char *server = getenv("PEEBEE_BENCH_READ_PROGRAM"), *log = getenv("PEEBEE_BENCH_READ_LOG");
    if (!server || !log) return;
    char name[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", name, sizeof name - 1);
    if (n < 0) return;
    name[n] = 0;
    if (!strcmp(server, name)) log_fd = open(log, O_WRONLY | O_CREAT | O_TRUNC | O_APPEND | O_CLOEXEC, 0600);
}

static void record(int fd, ssize_t bytes) {
    if (log_fd < 0 || bytes <= 0) return;
    int saved = errno;
    struct stat st;
    if (fstat(fd, &st) == 0 && S_ISREG(st.st_mode)) {
        char link[32], path[PATH_MAX], line[48];
        snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
        ssize_t n = readlink(link, path, sizeof path - 1);
        if (n >= 0) path[n] = 0;
        const char *base = n >= 0 ? strrchr(path, '/') : NULL;
        const char *name = base ? base + 1 : "";
        int db = !strncmp(name, "peebee.db", 9) && (!name[9] || name[9] == '-' || name[9] == ' ');
        int length = snprintf(line, sizeof line, "%s %zd\n", db ? "db" : "file", bytes);
        ssize_t written;
        do { written = write(log_fd, line, length); } while (written < 0 && errno == EINTR);
        if (written != length) {
            const char error[] = "file counts: could not record a read\n";
            (void)write(STDERR_FILENO, error, sizeof error - 1);
            _exit(1);
        }
    }
    errno = saved;
}

ssize_t read(int fd, void *buffer, size_t size) {
    ssize_t bytes = next_read ? next_read(fd, buffer, size) : syscall(SYS_read, fd, buffer, size);
    record(fd, bytes);
    return bytes;
}

ssize_t pread(int fd, void *buffer, size_t size, off_t at) {
    ssize_t bytes = next_pread ? next_pread(fd, buffer, size, at) : syscall(SYS_pread64, fd, buffer, size, at);
    record(fd, bytes);
    return bytes;
}
