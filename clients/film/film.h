/* Peebee film helper, version 1 (#349). One 128-byte little-endian message per
 * SOCK_SEQPACKET record. Zero unused bytes. Reject truncated records, the
 * wrong version, and unknown kinds. No pointers or strings cross the socket.
 * All times are microseconds from the start of the film, not the container.
 * OPEN and initial KIND use run 0. GOAL increases run even across restarts.
 * Echo the originating run in replies, including returns after cancellation. */
#ifndef PEEBEE_FILM_H
#define PEEBEE_FILM_H
#include <stddef.h>
#include <stdint.h>

#if __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "film messages require little endian"
#endif

enum { FILM_VERSION = 1, FILM_BYTES = 128, FILM_BLOCK_BYTES = 256 * 1024 };
enum {
    FILM_OPEN = 1, FILM_GOAL, FILM_HAVE, FILM_NONE, FILM_FREE, FILM_TRACK,
    FILM_NEED = 7, FILM_BACK, FILM_KIND, FILM_PICTURE, FILM_SOUND, FILM_END, FILM_TROUBLE
};
enum { FILM_VIDEO = 0, FILM_AUDIO = 1, FILM_INPUT = 2 };  /* INPUT is only for HAVE and BACK */
enum { FILM_EXACT = 0, FILM_SNAP, FILM_GLANCE };
enum { FILM_KEYFRAME = 0, FILM_TARGET, FILM_FOLLOWING };
enum { FILM_YUV420P = 1, FILM_YUV422P, FILM_YUV444P };
enum { FILM_OK = 0, FILM_EOF, FILM_CANCELLED, FILM_IO, FILM_DAMAGED, FILM_UNSUPPORTED,
       FILM_LIMIT, FILM_PROTOCOL };

/* Each producer numbers its loans from 1, never reusing a serial on this
 * connection. Return even discarded data. BACK returns HAVE, FREE returns
 * PICTURE or SOUND. Match pool and loan before reuse, not just slot or run. */
typedef struct { uint64_t serial; uint32_t slot, pool; } FilmLoan;

static inline int film_same_loan(FilmLoan a, FilmLoan b) {
    return a.serial && a.serial == b.serial && a.slot == b.slot && a.pool == b.pool;
}

typedef struct {
    uint32_t kind, version;
    uint64_t run;
    union {
        uint8_t payload[112];
        /* Sealed mappings. Input blocks, then separate picture and sound
         * pools. Slot indices start at 0. Each side writes only its own pool.
         * size is the known byte count, or -1 if unknown. */
        struct {
            int64_t size;
            uint32_t growing, blocks, pictures, picture_bytes, sounds, sound_frames;
            uint32_t max_width, max_height;
        } open;
        struct {
            int64_t at_us, byte_hint, slack_us; /* -1 for no hint, slack only for SNAP */
            uint32_t mode;
        } goal;
        struct { int64_t at_us; uint32_t stream; } track;
        /* One outstanding NEED per cursor and run. Echo block and cursor in HAVE
         * or NONE. bytes is valid input length, at most FILM_BLOCK_BYTES. A
         * stale HAVE still needs its BACK, even if no bytes were read. */
        struct { uint64_t block; uint32_t cursor, reason; } need, none;
        struct { uint64_t block; uint32_t cursor, bytes; FilmLoan loan; } have;
        FilmLoan back, release;
        /* Stable wire values, never FFmpeg structs. Codec is a little-endian
         * FourCC and language is three lower-case ISO 639-2 letters packed
         * low byte first. Zero means unknown. Rotation clockwise in degrees. */
        struct {
            int64_t duration_us;
            uint32_t stream, type, codec, language, width, height, sar_num, sar_den;
            uint32_t rotation, matrix, range, primaries, transfer;
        } track_info;
        /* Offset from slot start, positive byte stride, Y/U/V order. More
         * than 8 bits uses little-endian 16-bit samples. Validate each plane
         * against picture_bytes before reading. Colour numbers use H.273,
         * range 0 unspecified, 1 limited, 2 full. */
        struct {
            FilmLoan loan;
            int64_t at_us, duration_us;
            uint32_t offset[3], stride[3], width, height, layout, bits;
            uint32_t matrix, range, primaries, transfer, stage;
        } picture;
        /* Ring of fixed slots. Interleaved stereo f32 at 48 kHz. A piece
         * starts at the slot boundary and never crosses into the next slot. */
        struct { FilmLoan loan; int64_t at_us; uint32_t frames; } sound;
        struct { uint32_t cursor, reason; } end, trouble;
    };
} FilmMessage;

_Static_assert(sizeof(FilmMessage) == FILM_BYTES, "film record size");
_Static_assert(offsetof(FilmMessage, run) == 8, "film run");
_Static_assert(offsetof(FilmMessage, payload) == 16, "film payload");
_Static_assert(offsetof(FilmMessage, have.loan) == 32, "input loan");
_Static_assert(offsetof(FilmMessage, picture.at_us) == 32, "picture time");
_Static_assert(offsetof(FilmMessage, picture.stage) == 104, "picture stage");
_Static_assert(offsetof(FilmMessage, sound.frames) == 40, "sound length");
#endif
