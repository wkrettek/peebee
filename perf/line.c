// A bad line between two network namespaces, where the kernel has no netem: packets go through here, late, one after the other at
// the line's speed, and some not at all. The ends keep their own real TCP.
//   line NETNS_A NETNS_B DELAY_MS KBIT_S LOSS_PERCENT SEED      (10.9.0.1 is in A, 10.9.0.2 in B; - is where it was started)
// DELAY_MS is the whole way there and back. On SIGUSR1 it prints packets and bytes each way since the last time.
#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/if.h>
#include <linux/if_tun.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>
#define SLOTS 4096
#define MTU 1500
struct packet { uint64_t at; int size; unsigned char data[MTU + 100]; };
struct way { struct packet *q; unsigned head, tail; uint64_t free_at; int in, out; uint64_t packets, bytes, lost; };
static uint64_t seed;
static volatile sig_atomic_t asked;
static void ask(int s) { (void)s; asked = 1; }
static double unit(void) { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; return (double)(seed >> 11) / 9007199254740992.0; }
static uint64_t now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec; }
static int tun(const char *ns, const char *mine) {
  char path[200], cmd[300]; snprintf(path, sizeof path, strcmp(ns, "-") ? "/run/netns/%s" : "/proc/self/ns/net", ns);
  int f = open(path, O_RDONLY); if (f < 0 || setns(f, CLONE_NEWNET)) { perror(ns); exit(1); } close(f);
  int t = open("/dev/net/tun", O_RDWR | O_NONBLOCK); struct ifreq r; memset(&r, 0, sizeof r); r.ifr_flags = IFF_TUN | IFF_NO_PI; strcpy(r.ifr_name, "line");
  if (t < 0 || ioctl(t, TUNSETIFF, &r)) { perror("tun"); exit(1); }
  snprintf(cmd, sizeof cmd, "ip addr add %s/24 dev line && ip link set line mtu %d up txqueuelen 1000 && ip link set lo up", mine, MTU);
  if (system(cmd)) exit(1);
  return t;
}
int main(int n, char **v) {
  if (n != 7) { fprintf(stderr, "usage: line NETNS_A NETNS_B DELAY_MS KBIT_S LOSS_PERCENT SEED\n"); return 2; }
  uint64_t delay = (uint64_t)(atof(v[3]) * 500000); double ns_per_byte = 8e6 / atof(v[4]), loss = atof(v[5]) / 100; seed = strtoull(v[6], 0, 10) * 0x9E3779B97F4A7C15u + 1;
  struct way w[2]; memset(w, 0, sizeof w);
  int a = tun(v[1], "10.9.0.1"), b = tun(v[2], "10.9.0.2"); w[0].in = w[1].out = a; w[0].out = w[1].in = b;
  for (int i = 0; i < 2; i++) if (!(w[i].q = malloc(SLOTS * sizeof *w[i].q))) return 1;
  signal(SIGUSR1, ask); puts("ready"); fflush(stdout);
  // A router holds about a fifth of a second, and at least some packets.
  uint64_t most = 200000000u;
  for (;;) {
    uint64_t t = now(), next = UINT64_MAX;
    for (int i = 0; i < 2; i++) {
      struct way *x = &w[i];
      while (x->head != x->tail && x->q[x->head % SLOTS].at <= t) { struct packet *p = &x->q[x->head++ % SLOTS]; if (write(x->out, p->data, (size_t)p->size) < 0) x->lost++; }
      if (x->head != x->tail && x->q[x->head % SLOTS].at < next) next = x->q[x->head % SLOTS].at;
    }
    if (asked) { asked = 0; printf("%lu %lu %lu %lu %lu %lu\n", w[0].packets, w[0].bytes, w[0].lost, w[1].packets, w[1].bytes, w[1].lost); fflush(stdout); for (int i = 0; i < 2; i++) w[i].packets = w[i].bytes = w[i].lost = 0; }
    struct pollfd f[2] = {{a, POLLIN, 0}, {b, POLLIN, 0}}; struct timespec wait = {1, 0};
    if (next != UINT64_MAX) { uint64_t d = next > t ? next - t : 0; wait.tv_sec = (time_t)(d / 1000000000u); wait.tv_nsec = (long)(d % 1000000000u); }
    if (ppoll(f, 2, &wait, 0) <= 0) continue;
    for (int i = 0; i < 2; i++) for (int k = 0; k < 64; k++) {
      struct way *x = &w[i]; static unsigned char spare[MTU + 100]; int full = x->tail - x->head >= SLOTS; struct packet *p = &x->q[x->tail % SLOTS];
      ssize_t size = read(x->in, full ? spare : p->data, MTU + 100); if (size <= 0) break;
      t = now(); x->packets++; x->bytes += (uint64_t)size; uint64_t from = x->free_at > t ? x->free_at : t;
      if (full || from - t > most || unit() < loss) { x->lost++; continue; }
      x->free_at = from + (uint64_t)((double)size * ns_per_byte); p->size = (int)size; p->at = x->free_at + delay; x->tail++;
    }
  }
}
