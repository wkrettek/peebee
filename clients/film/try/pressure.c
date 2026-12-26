// Exercise the real helper when the app replaces or stalls a seek, stops
// reading, supplies bad input or sizes picture slots after discovery.
#define _GNU_SOURCE
#include "../sandbox.h"
#include <assert.h>
#include <dirent.h>
#include <stdio.h>
#include <stdlib.h>
#include <fcntl.h>
#include <poll.h>
#include <sched.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <unistd.h>
#ifndef F_SEAL_FUTURE_WRITE
#define F_SEAL_FUTURE_WRITE 0x10
#endif

enum { LATE = 128, SLOT_BYTES = 24576, TALL_BYTES = 49152 };
static int conn;
static int film, interrupt, stall, check_sandbox;
static pid_t helper_pid;
static unsigned char *input;

static void send_message(FilmMessage m) {
    m.version = FILM_VERSION;
    assert(send(conn, &m, sizeof m, MSG_NOSIGNAL) == sizeof m);
}

static FilmMessage read_message(void) {
    FilmMessage m;
    assert(recv(conn, &m, sizeof m, MSG_TRUNC) == sizeof m);
    assert(m.version == FILM_VERSION);
    return m;
}

static void goal_at(uint64_t run, int64_t to, unsigned mode) {
    send_message((FilmMessage){ .kind = FILM_GOAL, .run = run, .goal = {
        .voice = run, .at_us = to, .mode = mode, .byte_hint = -1, .show = 1, .track = -1 } });
}

static void jump(uint64_t run, int64_t to) {
    goal_at(run, to, FILM_EXACT);
}

static void sandbox_rules(void) {
    pid_t child = fork();
    assert(child >= 0);
    if (child == 0) {
        assert(confine_film() == 0);
        assert(open("/dev/null", O_RDONLY) == -1 && errno == EPERM);
        assert(socket(AF_UNIX, SOCK_SEQPACKET, 0) == -1 && errno == EPERM);
        assert(syscall(SYS_clone, (unsigned long)CLONE_THREAD, 0, 0, 0, 0) == -1 && errno == EPERM);
#ifdef SYS_clone3
        assert(syscall(SYS_clone3, NULL, 0) == -1 && errno == ENOSYS);
#endif
        void *page = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
        assert(page != MAP_FAILED);
        assert(mprotect(page, 4096, PROT_READ | PROT_EXEC) == -1 && errno == EPERM);
        assert(mmap(NULL, 4096, PROT_READ | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) == MAP_FAILED && errno == EPERM);
        assert(munmap(page, 4096) == 0);
        _exit(0);
    }
    int status;
    assert(waitpid(child, &status, 0) == child && WIFEXITED(status) && WEXITSTATUS(status) == 0);
}

static unsigned filters(pid_t pid, pid_t thread) {
    char path[96], line[256];
    snprintf(path, sizeof path, "/proc/%ld/task/%ld/status", (long)pid, (long)thread);
    FILE *status = fopen(path, "r");
    assert(status);
    unsigned count = 0;
    while (fgets(line, sizeof line, status))
        if (sscanf(line, "Seccomp_filters: %u", &count) == 1) break;
    fclose(status);
    return count;
}

static unsigned confined(void) {
    char path[64];
    snprintf(path, sizeof path, "/proc/%ld/task", (long)helper_pid);
    DIR *tasks = opendir(path);
    assert(tasks);
    unsigned inherited = filters(getpid(), getpid()), threads = 0;
    for (struct dirent *d; (d = readdir(tasks)); ) {
        if (d->d_name[0] == '.') continue;
        ++threads;
        // The launcher can already be under a container seccomp filter.
        assert(filters(helper_pid, (pid_t)strtol(d->d_name, NULL, 10)) > inherited);
    }
    closedir(tasks);
    assert(threads >= 2);
    return threads;
}

static void supply(FilmMessage need, uint64_t *loan) {
    const uint64_t block = need.need.byte / FILM_BLOCK_BYTES;
    ssize_t bytes = pread(film, input, FILM_BLOCK_BYTES, block * FILM_BLOCK_BYTES);
    assert(bytes > 0);
    send_message((FilmMessage){ .kind = FILM_HAVE, .run = need.run,
        .have = { .loan = ++*loan, .block = block, .valid = bytes } });
    FilmMessage back = read_message();
    assert(back.kind == FILM_BACK && back.back.loan == *loan);
}

static FilmMessage until(unsigned kind, uint64_t *loan) {
    for (;;) {
        FilmMessage m = read_message();
        if (m.kind == kind) return m;
        if (m.kind == FILM_NEED) {
            if (check_sandbox) {
                confined();
                check_sandbox = 0;
            }
            if (stall && m.run == 1) {
                // Withhold the index. As long as this place is wanted the
                // helper waits, because the line may only be slow. A new
                // goal gets through at once: it reopens from byte 0.
                stall = 0;
                struct pollfd quiet = { .fd = conn, .events = POLLIN };
                assert(poll(&quiet, 1, 700) == 0);
                jump(2, 61000000);
                assert(poll(&quiet, 1, 200) == 1);
                m = read_message();
                assert(m.kind == FILM_NEED && m.need.byte == 0);
            }
            // Replace the very first seek while FFmpeg is reading the index.
            if (m.run == 1 && kind == FILM_PICTURE && m.need.byte > 0 && interrupt) {
                interrupt = 0;
                jump(2, 61000000);
            }
            supply(m, loan);
        } else {
            assert(m.kind == FILM_KIND && kind == FILM_READY);
        }
    }
}

static FilmMessage frame(uint64_t *loan, const unsigned char *pixels, uint64_t run,
                         uint64_t number, unsigned index, unsigned flag) {
    FilmMessage m = until(FILM_PICTURE, loan);
    assert(m.run == run && m.picture.picture == number && m.picture.slot < 2);
    assert((m.picture.flags & ~FILM_KEY) == flag);
    assert(m.picture.at_us == (index * 1000 + 12) / 24 * 1000);
    const unsigned char *row = pixels + m.picture.slot * SLOT_BYTES + 8 * 512;
    unsigned drawn = 0;
    for (unsigned i = 0; i < 32; ++i) drawn = drawn * 2 + (row[16 * i + 8] > 125);
    assert(drawn == index);
    return m;
}

static void release(FilmMessage m) {
    send_message((FilmMessage){ .kind = FILM_FREE, .run = m.run, .release.picture = m.picture.picture });
}

static void held(uint64_t *loan, const unsigned char *pixels, const char *trial) {
    until(FILM_READY, loan);
    // Warm the index and leave the reader near the other end of the file.
    jump(1, 83208000);
    FilmMessage shot;
    do {
        shot = until(FILM_PICTURE, loan);
        release(shot);
    } while (!(shot.picture.flags & FILM_FINAL));
    assert(shot.run == 1 && shot.picture.at_us == 83208000);

    goal_at(2, 61250000, FILM_GLANCE);
    FilmMessage need = until(FILM_NEED, loan);
    assert(need.run == 2 && need.need.cursor == FILM_VIDEO && need.need.byte > 0);
    // The decoder has started the first glance, but no picture is ready.
    goal_at(3, 3000000, FILM_GLANCE);
    int exact = !strcmp(trial, "glance-exact");
    goal_at(4, 0, exact ? FILM_EXACT : FILM_GLANCE);
    if (!strcmp(trial, "glance-stall")) {
        // Withhold the old block. Let the old glance use its time budget,
        // then expect the newest without another GOAL or overdue HAVE.
        struct pollfd quiet = { .fd = conn, .events = POLLIN };
        assert(poll(&quiet, 1, 60) == 0);
        assert(poll(&quiet, 1, 1500) == 1);
    } else if (!exact) {
        supply(need, loan);
        shot = until(FILM_PICTURE, loan);
        assert(shot.run == 2 && shot.picture.flags == FILM_KEY);
        assert(shot.picture.at_us >= 50000000 && shot.picture.at_us <= 61250000);
        release(shot);
    }
    shot = until(FILM_PICTURE, loan);
    assert(shot.run == 4 && shot.picture.at_us == 0 && (shot.picture.flags & FILM_FINAL));
    assert(pixels[shot.picture.slot * SLOT_BYTES + 8 * 512 + 504] < 125);
    release(shot);
}

static void snap_goal(uint64_t run, int64_t at, int64_t slack) {
    send_message((FilmMessage){ .kind = FILM_GOAL, .run = run, .goal = {
        .voice = run, .at_us = at, .slack_us = slack, .mode = FILM_SNAP,
        .byte_hint = -1, .show = 1, .track = -1 } });
}

static void snap_keys(uint64_t *loan, const unsigned char *pixels) {
    until(FILM_READY, loan);
    snap_goal(1, 4800000, 5100000);
    FilmMessage before = frame(loan, pixels, 1, 1, 0, FILM_FINAL);
    assert(before.picture.flags == (FILM_FINAL | FILM_KEY));
    release(before);

    snap_goal(2, 5200000, 5100000);
    FilmMessage after = frame(loan, pixels, 2, 2, 240, FILM_FINAL);
    assert(after.picture.flags == (FILM_FINAL | FILM_KEY));
    send_message((FilmMessage){ .kind = FILM_SHOW, .run = 2 });
    // Playback follows the snapped clock, even if the slider was earlier.
    FilmMessage next = frame(loan, pixels, 2, 3, 241, FILM_FOLLOWING);

    snap_goal(3, 5000000, 5000000);
    release(next);
    release(after);
    release(frame(loan, pixels, 3, 4, 0, FILM_FINAL));

    // Neither key is close enough. Show the earlier key only as a preview.
    snap_goal(4, 6250000, 200000);
    FilmMessage preview = frame(loan, pixels, 4, 5, 0, 0);
    assert(preview.picture.flags == FILM_KEY);
    release(preview);
    release(frame(loan, pixels, 4, 6, 150, FILM_FINAL));

    // MOV can seek one group too early at the last key's indexed DTS.
    snap_goal(5, 80220476, 5200000);
    release(frame(loan, pixels, 5, 7, 1920, FILM_FINAL));
}

static void early_key(uint64_t *loan, const unsigned char *pixels) {
    until(FILM_READY, loan);
    jump(1, 1250000);
    FilmMessage key = frame(loan, pixels, 1, 1, 0, 0);
    assert(key.picture.flags == FILM_KEY);
    FilmMessage exact = frame(loan, pixels, 1, 2, 30, FILM_FINAL);
    assert(key.picture.slot != exact.picture.slot);
    assert(pixels[key.picture.slot * SLOT_BYTES + 8 * 512 + 504] < 125);

    // Keep the first slot on loan. The next goal has room for its final only.
    jump(2, 2000000);
    release(exact);
    FilmMessage second = frame(loan, pixels, 2, 3, 48, FILM_FINAL);
    assert(second.picture.slot == exact.picture.slot);
    release(second);
    release(key);

    // One frame from the keyframe does not need a separate preview.
    jump(3, 42000);
    release(frame(loan, pixels, 3, 4, 1, FILM_FINAL));
}

static void follow(uint64_t *loan, const unsigned char *pixels) {
    until(FILM_READY, loan);
    // Between frames: the decoder has already seen 31 to settle on 30.
    send_message((FilmMessage){ .kind = FILM_GOAL, .run = 1, .goal = {
        .voice = 1, .at_us = 1260000, .byte_hint = -1, .show = 0, .track = -1 } });
    send_message((FilmMessage){ .kind = FILM_SHOW, .run = 1 });
    FilmMessage a = frame(loan, pixels, 1, 1, 30, FILM_FINAL);
    send_message((FilmMessage){ .kind = FILM_SHOW, .run = 1 });
    FilmMessage b = frame(loan, pixels, 1, 2, 31, FILM_FOLLOWING);
    assert(a.picture.slot != b.picture.slot);
    // A late loan must come back even while both picture slots are held.
    send_message((FilmMessage){ .kind = FILM_HAVE, .have.loan = ++*loan });
    FilmMessage back = read_message();
    assert(back.kind == FILM_BACK && back.back.loan == *loan);
    release(b);
    FilmMessage c = frame(loan, pixels, 1, 3, 32, FILM_FOLLOWING);
    assert(c.picture.slot == b.picture.slot);

    // Replace the run while it is out of room. A stale SHOW has no effect.
    send_message((FilmMessage){ .kind = FILM_GOAL, .run = 2, .goal = {
        .voice = 2, .at_us = 83208000, .byte_hint = -1, .show = 0, .track = -1 } });
    send_message((FilmMessage){ .kind = FILM_SHOW, .run = 1 });
    release(c);
    release(a);
    send_message((FilmMessage){ .kind = FILM_SHOW, .run = 2 });
    release(frame(loan, pixels, 2, 4, 1997, FILM_FINAL));
    // While paused with both slots free we still get only the loan back.
    send_message((FilmMessage){ .kind = FILM_HAVE, .have.loan = ++*loan });
    back = read_message();
    assert(back.kind == FILM_BACK && back.back.loan == *loan);
    send_message((FilmMessage){ .kind = FILM_SHOW, .run = 2 });
    release(frame(loan, pixels, 2, 5, 1998, FILM_FOLLOWING));
    release(frame(loan, pixels, 2, 6, 1999, FILM_FOLLOWING));
    FilmMessage end = until(FILM_END, loan);
    assert(end.run == 2 && end.end.cursor == FILM_VIDEO);
    jump(3, 0);
    release(frame(loan, pixels, 3, 7, 0, FILM_FINAL));
}

// Play a film of 240 numbered pictures to its end. Each has to be the next, whoever decodes it.
// The sound reads too, so the block goes to one reader after the other.
static void through(uint64_t *loan, const unsigned char *pixels) {
    until(FILM_READY, loan);
    jump(1, 0);
    int64_t needs[2] = {-1, -1};
    uint64_t runs[2] = {0};
    int lent = 0;
    for (unsigned n = 0;;) {
        FilmMessage m = read_message();
        if (m.kind == FILM_END && m.end.cursor == FILM_VIDEO) { assert(n == 240); return; }
        if (m.kind == FILM_BACK) lent = 0;
        if (m.kind == FILM_SOUND) send_message((FilmMessage){ .kind = FILM_HEARD, .run = 1, .heard.place = m.sound.place + m.sound.frames });
        if (m.kind == FILM_NEED) needs[m.need.cursor] = m.need.byte, runs[m.need.cursor] = m.run;
        for (unsigned c = 0; c < 2; ++c) {
            if (lent || needs[c] < 0) continue;
            const uint64_t block = needs[c] / FILM_BLOCK_BYTES;
            ssize_t bytes = pread(film, input, FILM_BLOCK_BYTES, block * FILM_BLOCK_BYTES);
            assert(bytes > 0);
            send_message((FilmMessage){ .kind = FILM_HAVE, .run = runs[c],
                .have = { .loan = ++*loan, .block = block, .cursor = c, .valid = bytes } });
            lent = 1;
            needs[c] = -1;
        }
        if (m.kind != FILM_PICTURE) { assert(m.kind != FILM_TROUBLE); continue; }
        const unsigned char *row = pixels + m.picture.slot * TALL_BYTES + m.picture.offset[0] + 8 * m.picture.stride[0];
        unsigned drawn = 0;
        for (unsigned i = 0; i < 32; ++i) drawn = drawn * 2 + (row[16 * i + 8] > 125);
        assert(drawn == n && (m.picture.flags & (n ? FILM_FOLLOWING : FILM_FINAL)));
        if (!n++) send_message((FilmMessage){ .kind = FILM_SHOW, .run = 1 });
        release(m);
    }
}

static int memory(const char *name, size_t bytes) {
    int fd = memfd_create(name, MFD_ALLOW_SEALING | MFD_CLOEXEC);
    assert(fd >= 0 && ftruncate(fd, bytes) == 0);
    return fd;
}

int main(int argc, char **argv) {
    assert(argc == 4);
    check_sandbox = !strcmp(argv[3], "late");
    if (check_sandbox) sandbox_rules();
    interrupt = !strcmp(argv[3], "index");
    stall = !strcmp(argv[3], "stall");
    int room = !strcmp(argv[3], "room"), large_room = !strcmp(argv[3], "large-room");
    int dynamic = room || large_room;
    int hevc = !strcmp(argv[3], "hevc") || !strcmp(argv[3], "hevc-mp4");
    int avi_start = !strcmp(argv[3], "avi-start");
    int playback = !strcmp(argv[3], "follow");
    int key = !strcmp(argv[3], "key"), tall = !strcmp(argv[3], "through");
    int glance = !strncmp(argv[3], "glance", 6);
    int snap = !strcmp(argv[3], "snap");
    unsigned slots = playback || key || snap || glance || tall ? 2 : 1, slot_bytes = tall ? TALL_BYTES : SLOT_BYTES, sound_frames = tall ? 48000 : 1;
    size_t capacity = dynamic ? FILM_POOL_BYTES : slots * slot_bytes;
    film = open(argv[2], O_RDONLY | O_CLOEXEC);
    struct stat file;
    assert(film >= 0 && fstat(film, &file) == 0 && file.st_size > 0);
    int blocks = memory("blocks", FILM_BLOCK_BYTES);
    int pictures = memory("pictures", capacity);
    int sound = memory("sound", 8 * sound_frames);
    input = mmap(NULL, FILM_BLOCK_BYTES, PROT_READ | PROT_WRITE, MAP_SHARED, blocks, 0);
    void *pixels = mmap(NULL, capacity, PROT_READ, MAP_SHARED, pictures, 0);
    assert(input != MAP_FAILED && pixels != MAP_FAILED);
    const int fixed = F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL;
    assert(fcntl(blocks, F_ADD_SEALS, fixed | F_SEAL_FUTURE_WRITE) == 0);
    assert(fcntl(pictures, F_ADD_SEALS, fixed) == 0);
    assert(fcntl(sound, F_ADD_SEALS, fixed) == 0);

    int both[2];
    assert(socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, both) == 0);
    int small = 1024, large = 1 << 17;
    struct timeval timeout = { .tv_sec = 5 };
    conn = both[0];
    assert(setsockopt(both[1], SOL_SOCKET, SO_SNDBUF, &small, sizeof small) == 0);
    assert(setsockopt(conn, SOL_SOCKET, SO_SNDBUF, &large, sizeof large) == 0);
    assert(setsockopt(conn, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof timeout) == 0);
    assert(setsockopt(conn, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof timeout) == 0);
    pid_t pid = fork();
    assert(pid >= 0);
    if (pid == 0) {
        int from[] = { both[1], blocks, pictures, sound }, inherit[4];
        for (unsigned i = 0; i < 4; ++i) {
            inherit[i] = fcntl(from[i], F_DUPFD_CLOEXEC, 16);
            assert(inherit[i] >= 0);
        }
        for (unsigned i = 0; i < 4; ++i)
            assert(dup2(inherit[i], FILM_SOCKET_FD + i) == FILM_SOCKET_FD + (int)i);
        char *args[] = { argv[1], NULL }, *empty[] = { NULL };
        execve(argv[1], args, empty);
        _exit(1);
    }
    helper_pid = pid;
    close(both[1]);
    uint64_t loan = 0;
    send_message((FilmMessage){ .kind = FILM_OPEN, .open = {
        .size = file.st_size, .blocks = 1, .pictures = dynamic ? 0 : slots,
        .picture_bytes = dynamic ? 0 : slot_bytes,
        .sound_frames = sound_frames, .max_width = hevc ? 96 : 512,
        .max_height = hevc || avi_start || tall ? 64 : 16 } });
    if (dynamic) {
        FilmMessage track = until(FILM_KIND, &loan);
        assert(track.track_info.width == 512 && track.track_info.height == 16);
        // A goal may already be waiting when the app learns the dimensions.
        jump(1, 0);
        assert(read_message().kind == FILM_READY);
        send_message((FilmMessage){ .kind = FILM_ROOM, .room = {
            .pictures = 2, .picture_bytes = large_room ? FILM_POOL_BYTES / 2 + 1 : SLOT_BYTES } });
    }
    if (large_room || !strcmp(argv[3], "unsupported")) {
        FilmMessage m = until(FILM_TROUBLE, &loan);
        assert(m.trouble.scope == FILM_WHOLE && m.trouble.code == FILM_UNSUPPORTED);
        // The reason must survive pending traffic until the app closes.
        jump(1, 0);
        send_message((FilmMessage){ .kind = FILM_HAVE, .have = { .loan = ++loan } });
        m = read_message();
        assert(m.kind == FILM_BACK && m.back.loan == loan);
    } else if (!strcmp(argv[3], "full")) {
        FilmMessage track = until(FILM_KIND, &loan);
        assert(track.track_info.range == 2);
        until(FILM_READY, &loan);
        jump(1, 0);
        FilmMessage first = frame(&loan, pixels, 1, 1, 0, FILM_FINAL);
        assert(first.picture.range == 2);
        release(first);
        send_message((FilmMessage){ .kind = FILM_SHOW, .run = 1 });
        FilmMessage next = until(FILM_PICTURE, &loan);
        assert(next.picture.range == 2 && (next.picture.flags & FILM_FOLLOWING));
        const unsigned char *row = (const unsigned char *)pixels + 8 * 512;
        assert(row[8] < 8 && row[504] > 247);
        send_message((FilmMessage){ .kind = FILM_GOAL, .run = 2, .goal = {
            .voice = 2, .byte_hint = -1, .show = 0, .track = -1 } });
        release(next);
    } else if (avi_start) {
        const int64_t goals[] = {0, 40000, 400000, 39999, 800000, 319071, 0};
        const int64_t times[] = {40000, 40000, 400000, 40000, 800000, 280000, 40000};
        until(FILM_READY, &loan);
        for (unsigned i = 0; i < sizeof goals / sizeof *goals; ++i) {
            jump(i + 1, goals[i]);
            FilmMessage m = until(FILM_PICTURE, &loan);
            assert(m.run == i + 1 && (m.picture.flags & FILM_FINAL));
            assert(m.picture.at_us == times[i]);
            assert(!!(m.picture.flags & FILM_NEAREST) == (times[i] > goals[i]));
            release(m);
            if (i == 0) {
                send_message((FilmMessage){ .kind = FILM_SHOW, .run = 1 });
                for (int64_t time = 80000; time <= 800000; time += 40000) {
                    m = until(FILM_PICTURE, &loan);
                    assert(m.run == 1 && m.picture.at_us == time && (m.picture.flags & FILM_FOLLOWING));
                    release(m);
                }
                m = until(FILM_END, &loan);
                assert(m.run == 1 && m.end.cursor == FILM_VIDEO);
            }
        }
    } else if (!strcmp(argv[3], "turn") || !strcmp(argv[3], "top") || !strcmp(argv[3], "bottom")) {
        unsigned rotation = !strcmp(argv[3], "turn") ? 270 : 0;
        unsigned field = !strcmp(argv[3], "top") ? FILM_TOP_FIRST :
            !strcmp(argv[3], "bottom") ? FILM_BOTTOM_FIRST : FILM_PROGRESSIVE;
        FilmMessage track = until(FILM_KIND, &loan);
        assert(track.track_info.rotation == rotation);
        until(FILM_READY, &loan);
        jump(1, 0);
        FilmMessage m = until(FILM_PICTURE, &loan);
        assert(m.run == 1 && (m.picture.flags & FILM_FINAL));
        assert(m.picture.rotation == rotation && m.picture.field == field);
        release(m);
    } else if (tall) {
        through(&loan, pixels);
    } else if (!strcmp(argv[3], "threads")) {
        cpu_set_t affinity;
        assert(sched_getaffinity(0, sizeof affinity, &affinity) == 0);
        int cpus = CPU_COUNT(&affinity);
        unsigned decoders = cpus > 4 ? 4 : cpus;
        until(FILM_READY, &loan);
        // One that reads messages, one for the pictures, one for the sound, and the decoder's own.
        assert(confined() == 3 + (decoders > 1 ? decoders : 0));
        jump(1, 1250000);
        release(frame(&loan, pixels, 1, 1, 30, FILM_FINAL));
    } else if (glance) {
        held(&loan, pixels, argv[3]);
    } else if (snap) {
        snap_keys(&loan, pixels);
    } else if (key) {
        early_key(&loan, pixels);
    } else if (playback) {
        follow(&loan, pixels);
    } else if (hevc) {
        // Leaving a delayed picture in HEVC's output queue used to make
        // the next backward seek use the previous seek's timestamp.
        int mp4 = !strcmp(argv[3], "hevc-mp4");
        const int64_t goals[] = { mp4 ? 706213 : 709977, mp4 ? 44285 : 594867 };
        const int64_t times[] = { 680000, mp4 ? 40000 : 560000 };
        until(FILM_READY, &loan);
        for (unsigned i = 0; i < 2; ++i) {
            jump(i + 1, goals[i]);
            FilmMessage m = until(FILM_PICTURE, &loan);
            assert(m.run == i + 1 && (m.picture.flags & FILM_FINAL));
            assert(m.picture.at_us == times[i] && !(m.picture.flags & FILM_NEAREST));
            send_message((FilmMessage){ .kind = FILM_FREE, .run = m.run, .release.picture = m.picture.picture });
        }
    } else if (!strcmp(argv[3], "deep")) {
        until(FILM_READY, &loan);
        jump(1, 1250000);
        FilmMessage m = until(FILM_PICTURE, &loan);
        assert(m.run == 1 && m.picture.at_us == 1250000 && (m.picture.flags & FILM_FINAL));
        assert(m.picture.slot == 0 && m.picture.width == 512 && m.picture.height == 16);
        assert(m.picture.bits == 10 && m.picture.layout == FILM_YUV420P);
        assert(m.picture.offset[0] == 0 && m.picture.offset[1] == 16384 && m.picture.offset[2] == 20480);
        assert(m.picture.stride[0] == 1024 && m.picture.stride[1] == 512 && m.picture.stride[2] == 512);
        const uint16_t *samples = pixels;
        unsigned number = 0;
        for (unsigned cell = 0; cell < 32; ++cell) {
            unsigned y = samples[8 * 512 + 16 * cell + 8];
            assert(y <= 1023);
            number = 2 * number + (y > 500);
        }
        assert(number == 30);
        for (unsigned plane = 1; plane <= 2; ++plane) {
            unsigned value = samples[m.picture.offset[plane] / 2];
            assert(value > 480 && value < 544);
        }
        send_message((FilmMessage){ .kind = FILM_FREE, .run = m.run, .release.picture = m.picture.picture });
    } else if (!strcmp(argv[3], "hole")) {
        // Frame 30 cannot be decoded. Frame 29 is exact just before the
        // hole and only a substitute at the hole. Later, frame 48 is closer.
        until(FILM_READY, &loan);
        const int64_t goals[] = { 1240000, 1250000, 1708333, 2000000 };
        const int64_t times[] = { 1208333, 1208333, 2000000, 2000000 };
        for (unsigned i = 0; i < 4; ++i) {
            jump(i + 1, goals[i]);
            FilmMessage m = until(FILM_PICTURE, &loan);
            assert(m.run == i + 1 && (m.picture.flags & FILM_FINAL));
            assert(m.picture.at_us == times[i]);
            assert(!!(m.picture.flags & FILM_NEAREST) == (i == 1 || i == 2));
            send_message((FilmMessage){ .kind = FILM_FREE, .run = m.run, .release.picture = m.picture.picture });
        }
    } else if (interrupt || stall) {
        until(FILM_READY, &loan);
        uint64_t before = loan;
        jump(1, 60000000);
        FilmMessage m = until(FILM_PICTURE, &loan);
        assert(!interrupt && !stall && m.run == 2 && m.picture.at_us == 61000000);
        // Reaching 61 s by scanning this file takes over 20 blocks.
        assert(loan - before <= 12);
        send_message((FilmMessage){ .kind = FILM_FREE, .run = 2, .release.picture = m.picture.picture });
    } else {
        if (!room) {
            until(FILM_READY, &loan);
            for (uint64_t i = 1; i <= LATE; ++i)
                send_message((FilmMessage){ .kind = FILM_HAVE, .have = { .loan = loan + i } });
            for (uint64_t i = 1; i <= LATE; ++i) {
                FilmMessage m = read_message();
                assert(m.kind == FILM_BACK && m.back.loan == loan + i);
            }
            loan += LATE;
            jump(1, 0);
        }
        FilmMessage m = until(FILM_PICTURE, &loan);
        assert(m.run == 1 && m.picture.at_us == 0 && (m.picture.flags & FILM_FINAL));
        assert(m.picture.slot == 0 && m.picture.width == 512 && m.picture.height == 16);
        const uint64_t row = m.picture.offset[0] + 8ULL * m.picture.stride[0];
        assert(row <= SLOT_BYTES - 512);
        const unsigned char *luma = pixels;
        for (unsigned cell = 0; cell < 32; ++cell)
            assert(luma[row + 16 * cell + 8] < 125);
        send_message((FilmMessage){ .kind = FILM_FREE, .run = 1, .release.picture = m.picture.picture });
    }
    assert(!check_sandbox);
    close(conn);
    int status;
    assert(waitpid(pid, &status, 0) == pid && WIFEXITED(status) && WEXITSTATUS(status) == 0);
}
