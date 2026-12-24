// The floor: the least a server could do for the same bytes. One thread, epoll, and answers that
// are already in memory (or sendfile for files). It parses nothing and knows nothing, so no real
// server can beat it. perf/bench.mjs measures how far above it each server is.
//   floor PORT FILE N    GET /N -> N fixed bytes;  GET /file -> the Range asked for, by sendfile
//   floor scan DIR       reads the first and last 64 KiB of every file under DIR
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/sendfile.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

struct conn { const char *out; size_t left; off_t at, end; char head[256], in[4096]; size_t have; };
static char *body, scratch[65536];
static int file;
static off_t size;

static int visit(const char *p, const struct stat *s, int type, struct FTW *w) {
  (void)w;
  if (type != FTW_F) return 0;
  int fd = open(p, O_RDONLY);
  if (fd < 0) return 0;
  if (pread(fd, scratch, sizeof scratch, 0) < 0 || (s->st_size > (off_t)sizeof scratch && pread(fd, scratch, sizeof scratch, s->st_size - sizeof scratch) < 0)) perror(p);
  close(fd);
  return 0;
}
// 1 = finished this answer, 0 = socket full, -1 = gone
static int push(int fd, struct conn *c) {
  while (c->left) {
    ssize_t n = send(fd, c->out, c->left, MSG_NOSIGNAL | (c->at < c->end ? MSG_MORE : 0));
    if (n < 0) return errno == EAGAIN ? 0 : -1;
    c->out += n; c->left -= n;
  }
  while (c->at < c->end) {
    ssize_t n = sendfile(fd, file, &c->at, c->end - c->at);
    if (n < 0) return errno == EAGAIN ? 0 : -1;
    if (n == 0) return -1;
  }
  return 1;
}
int main(int argc, char **argv) {
  if (argc == 3 && !strcmp(argv[1], "scan")) return nftw(argv[2], visit, 64, FTW_PHYS);
  if (argc != 4) return 2;
  signal(SIGPIPE, SIG_IGN);
  file = open(argv[2], O_RDONLY);
  struct stat st; if (file < 0 || fstat(file, &st)) return perror(argv[2]), 1;
  size = st.st_size;
  size_t n = strtoul(argv[3], 0, 10);
  body = malloc(n + 200);
  int hl = sprintf(body, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: %zu\r\n\r\n", n);
  memset(body + hl, 'x', n);
  int l = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0), one = 1, ep = epoll_create1(0);
  setsockopt(l, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(atoi(argv[1])), .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
  if (bind(l, (void *)&a, sizeof a) || listen(l, 1024)) return perror("listen"), 1;
  struct epoll_event e = {.events = EPOLLIN, .data.fd = l}, ev[256];
  epoll_ctl(ep, EPOLL_CTL_ADD, l, &e);
  static struct conn *all[65536];
  for (;;) {
    int k = epoll_wait(ep, ev, 256, -1);
    for (int i = 0; i < k; i++) {
      int fd = ev[i].data.fd;
      if (fd == l) {
        while ((fd = accept4(l, 0, 0, SOCK_NONBLOCK)) >= 0) {
          setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
          all[fd] = calloc(1, sizeof(struct conn));
          e = (struct epoll_event){.events = EPOLLIN | EPOLLOUT | EPOLLET, .data.fd = fd};
          epoll_ctl(ep, EPOLL_CTL_ADD, fd, &e);
        }
        continue;
      }
      struct conn *c = all[fd]; int gone = 0;
      for (;;) {
        int r = push(fd, c);
        if (r <= 0) { gone = r < 0; break; }
        ssize_t got = read(fd, c->in + c->have, sizeof c->in - 1 - c->have);
        if (got <= 0) { gone = got == 0 || errno != EAGAIN; break; }
        c->have += got; c->in[c->have] = 0;
        char *end = strstr(c->in, "\r\n\r\n"); if (!end) continue;
        if (!strncmp(c->in, "GET /file", 9)) {
          long long from = 0, to = size - 1; char *g = strcasestr(c->in, "range: bytes=");
          if (g) sscanf(g + 13, "%lld-%lld", &from, &to);
          if (to >= size) to = size - 1;
          c->left = sprintf(c->head, "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes %lld-%lld/%lld\r\nContent-Length: %lld\r\n\r\n", from, to, (long long)size, to - from + 1);
          c->out = c->head; c->at = from; c->end = to + 1;
        } else { c->out = body; c->left = hl + n; }
        size_t used = end + 4 - c->in; memmove(c->in, end + 4, c->have - used); c->have -= used;
      }
      if (gone) { close(fd); free(c); all[fd] = 0; }
    }
  }
}
