// Drive the real helper through the player's own socket and shared memory.
// The small films fit in one block. Send the visible rows (without padding)
// and the picture header to zoo.mjs before returning the picture.
#include "../../clients/film/joint.c"
#include <assert.h>
#include <inttypes.h>
#include <poll.h>
#include <stdio.h>
#include <sys/stat.h>

enum { SLOT = 256 * 1024, SIDE = 192 };
static uint64_t host;

static void tell(FilmMessage m) {
    m.version = FILM_VERSION;
    assert(peebee_joint_send(host, (uint8_t *)&m, sizeof m) == 1);
}

static void copy(FilmMessage m, unsigned slots) {
    const typeof(m.picture) p = m.picture;
    assert(p.width && p.width <= SIDE && p.height && p.height <= SIDE && p.slot < slots);
    assert(p.bits == 8 || p.bits == 10 || p.bits == 12);
    assert(p.layout >= FILM_YUV420P && p.layout <= FILM_YUV444P);
    printf("%" PRId64 " %u %u %u %u %u %u %u %u %u %u\n", p.at_us, p.flags, p.width, p.height,
           p.bits, p.layout, p.rotation, p.field, p.sar_num, p.sar_den, p.range);
    for (unsigned i = 0; i < 3; i++) {
        unsigned w = i && p.layout != FILM_YUV444P ? (p.width + 1) / 2 : p.width;
        unsigned h = i && p.layout == FILM_YUV420P ? (p.height + 1) / 2 : p.height;
        unsigned bytes = w * (p.bits > 8 ? 2 : 1);
        assert(p.stride[i] >= bytes);
        for (unsigned y = 0; y < h; y++) {
            uint8_t row[SIDE * 2];
            uint64_t at = p.offset[i] + (uint64_t)y * p.stride[i];
            assert(at + bytes <= SLOT);
            assert(!peebee_joint_look(host, p.slot * SLOT + at, row, bytes));
            assert(fwrite(row, 1, bytes, stdout) == bytes);
        }
    }
}

int main(int argc, char **argv) {
    assert(argc > 6);
    unsigned frames = strtoul(argv[3], NULL, 10), shown = 0;
    int known = strcmp(argv[4], "auto") != 0;
    unsigned slots = strtoul(argv[5], NULL, 10);
    assert(slots == 1 || slots == 2);
    int next = 6;
    struct stat file;
    int fd = open(argv[2], O_RDONLY | O_CLOEXEC);
    assert(fd >= 0 && !fstat(fd, &file) && file.st_size > 0 && file.st_size <= FILM_BLOCK_BYTES);
    uint8_t film[FILM_BLOCK_BYTES];
    assert(read(fd, film, file.st_size) == file.st_size);
    close(fd);
    host = peebee_joint_new(1);
    assert(host && !peebee_joint_put(host, 0, 0, film, file.st_size));
    // The joint needs a sound descriptor. Leave sound_frames zero in OPEN
    // so this picture-only trial does not start a second reader.
    assert(!peebee_joint_start(host, (uint8_t *)argv[1], strlen(argv[1]), slots * SLOT, 1));
    tell((FilmMessage){ .kind = FILM_OPEN, .open = { .size = file.st_size, .blocks = 1,
        .start_known = known, .start_us = known ? strtoll(argv[4], NULL, 10) : 0,
        .pictures = slots, .picture_bytes = SLOT, .max_width = SIDE, .max_height = SIDE } });
    struct pollfd sock = { .fd = peebee_joint_socket(host), .events = POLLIN };
    uint64_t run = 0, loan = 0, picture = 0, preview = 0;
    for (;;) {
        FilmMessage m;
        assert(poll(&sock, 1, 3000) == 1);
        assert(peebee_joint_receive(host, (uint8_t *)&m, sizeof m) == sizeof m && m.version == FILM_VERSION);
        switch (m.kind) {
        case FILM_NEED:
            assert(m.need.byte < (uint64_t)file.st_size && !m.need.file);
            tell((FilmMessage){ .kind = FILM_HAVE, .run = m.run,
                .have = { .loan = ++loan, .valid = file.st_size, .cursor = m.need.cursor } });
            continue;
        case FILM_BACK: case FILM_KIND: continue;
        case FILM_END:
            assert(m.end.cursor == FILM_VIDEO && m.run == 1 && run == 1 && shown == frames);
            break;
        case FILM_READY: assert(!run); break;
        case FILM_TROUBLE:
            if (run <= 1 && !shown && m.trouble.code == FILM_UNSUPPORTED) {
                // Only a whole-film refusal tells the player to convert.
                // A missed first goal leaves the screen black.
                if (m.trouble.scope != FILM_WHOLE) {
                    fprintf(stderr, "unsupported on one goal only, no conversion\n");
                    peebee_joint_free(host);
                    return 1;
                }
                peebee_joint_free(host);
                return 2;
            }
            if (run == 1) {
                fprintf(stderr, "trouble %u after %u of %u playback pictures\n", m.trouble.code, shown, frames);
                peebee_joint_free(host);
                return 1;
            }
            assert(run > 1 && m.run == run && m.trouble.scope == FILM_THIS_RUN);
            printf("trouble %u\n", m.trouble.code);
            break;
        case FILM_PICTURE:
            assert(run && m.run == run && m.picture.picture > picture);
            picture = m.picture.picture;
            unsigned expected = run == 1 && shown ? FILM_FOLLOWING : FILM_FINAL;
            int early = m.picture.flags == FILM_KEY;
            if (early) {
                assert(slots > 1 && run > 1 && preview != run);
                preview = run;
            } else assert((m.picture.flags & (FILM_FINAL | FILM_FOLLOWING)) == expected);
            copy(m, slots);
            tell((FilmMessage){ .kind = FILM_FREE, .run = run, .release.picture = m.picture.picture });
            if (early) continue; // Still owed the exact picture on this run.
            // Play from zero through END, returning each picture. The rest
            // of the goals are paused seeks on the same open film.
            if (run == 1) {
                assert(shown < frames);
                if (++shown == 1) tell((FilmMessage){ .kind = FILM_SHOW, .run = run });
                continue;
            }
            break;
        default: assert(0);
        }
        if (next == argc) break;
        int64_t to = run ? strtoll(argv[next++], NULL, 10) : 0;
        run++;
        tell((FilmMessage){ .kind = FILM_GOAL, .run = run, .goal = {
            .voice = run, .at_us = to, .byte_hint = -1, .show = 1, .track = -1 } });
    }
    peebee_joint_free(host);
    return 0;
}
