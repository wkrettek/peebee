// Exercise the real helper when the app replaces or stalls a seek, stops
// reading, supplies bad input or sizes picture slots after discovery.
#define _GNU_SOURCE
#include "../film.h"
#include <assert.h>
#include <fcntl.h>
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

enum { LATE = 128, SLOT_BYTES = 24576 };
static int conn;
static int film, interrupt, stall;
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

static void jump(uint64_t run, int64_t to) {
    send_message((FilmMessage){ .kind = FILM_GOAL, .run = run, .goal = {
        .voice = run, .at_us = to, .byte_hint = -1, .show = 1, .track = -1 } });
}

static FilmMessage until(unsigned kind, uint64_t *loan) {
    for (;;) {
        FilmMessage m = read_message();
        if (m.kind == kind) return m;
        if (m.kind == FILM_NEED) {
            if (stall && m.run == 1) {
                // Withhold the index. The helper has to reopen from byte 0.
                stall = 0;
                m = read_message();
                assert(m.kind == FILM_NEED && m.need.byte == 0);
                jump(2, 61000000);
            }
            // Replace the very first seek while FFmpeg is reading the index.
            if (m.run == 1 && kind == FILM_PICTURE && m.need.byte > 0 && interrupt) {
                interrupt = 0;
                jump(2, 61000000);
            }
            const uint64_t block = m.need.byte / FILM_BLOCK_BYTES;
            ssize_t bytes = pread(film, input, FILM_BLOCK_BYTES, block * FILM_BLOCK_BYTES);
            assert(bytes > 0);
            send_message((FilmMessage){ .kind = FILM_HAVE, .run = m.run,
                .have = { .loan = ++*loan, .block = block, .valid = bytes } });
            FilmMessage back = read_message();
            assert(back.kind == FILM_BACK && back.back.loan == *loan);
        } else {
            assert(m.kind == FILM_KIND && kind == FILM_READY);
        }
    }
}

static int memory(const char *name, size_t bytes) {
    int fd = memfd_create(name, MFD_ALLOW_SEALING | MFD_CLOEXEC);
    assert(fd >= 0 && ftruncate(fd, bytes) == 0);
    return fd;
}

int main(int argc, char **argv) {
    assert(argc == 4);
    interrupt = !strcmp(argv[3], "index");
    stall = !strcmp(argv[3], "stall");
    int room = !strcmp(argv[3], "room"), large_room = !strcmp(argv[3], "large-room");
    int dynamic = room || large_room;
    size_t capacity = dynamic ? FILM_POOL_BYTES : SLOT_BYTES;
    film = open(argv[2], O_RDONLY | O_CLOEXEC);
    struct stat file;
    assert(film >= 0 && fstat(film, &file) == 0 && file.st_size > 0);
    int blocks = memory("blocks", FILM_BLOCK_BYTES);
    int pictures = memory("pictures", capacity);
    int sound = memory("sound", 8);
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
    close(both[1]);
    uint64_t loan = 0;
    send_message((FilmMessage){ .kind = FILM_OPEN, .open = {
        .size = file.st_size, .blocks = 1, .pictures = dynamic ? 0 : 1,
        .picture_bytes = dynamic ? 0 : SLOT_BYTES,
        .sound_frames = 1, .max_width = 512, .max_height = 16 } });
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
    close(conn);
    int status;
    assert(waitpid(pid, &status, 0) == pid && WIFEXITED(status) && WEXITSTATUS(status) == 0);
}
