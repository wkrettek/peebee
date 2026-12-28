/* Peebee film helper, #349 round 3. One 128-byte little-endian record per
 * SOCK_SEQPACKET message (fixed-size stream records on Mac).
 * Zero unused bytes. No pointers, strings or fds.
 * Check the received length (including MSG_TRUNC), version, direction and
 * each field's limits before arithmetic. Bad records end the connection.
 * The app never blocks sending. The helper always keeps a reader running.
 *
 * All times are signed microseconds. Film time starts at zero. OPEN and
 * discovery use run 0. GOAL increases run even across helper restarts.
 * Echo the originating run even when returning work after cancellation.
 *
 * The helper starts without arguments or environment. Descriptor 3 is the
 * socket, 4 the film's blocks (read-only), 5 the pictures, 6 the sound ring.
 * 0 to 2 are /dev/null and nothing else is open.
 *
 * Joint rules and test cases (round 3 names include app tests still to land).
 * - Each unreplaced goal ends in one FINAL or TROUBLE. END is extra. Only
 *   the helper applies the 1 ms tolerance (first, trouble, film late.mp4).
 * - A cursor is lent the block of its NEED and those after it that are in
 *   the app's store, so that it never waits for the app's window to be
 *   drawn. FILM_LENT in all, or an eighth of a smaller store. It keeps
 *   each until it leaves it. Only NEED moves this, never BACK (paused).
 * - Never cancel open or seek for a new goal. Reopen after 300 ms in a
 *   seek, but only for a new goal: a slow line is waited for. Reads
 *   during decode may be cancelled (pressure.c index, stall).
 * - Exact replaces all. A glance never stops a glance. While glancing,
 *   show even an older goal if newer than the screen (held).
 * - On whole-film TROUBLE wait for the app to close. Drain the socket
 *   before declaring death. Three deaths within 5 s of film stop retries
 *   after one conversion request (pressure.c unsupported, app death limit).
 * - Copy to screen, then FREE immediately. No unmap during drawing (stale).
 * - Size slots after KIND, no later descriptors (pressure.c room, large-room).
 * - NV12 and P010 have interleaved UV. P010 uses the high bits (chip copy).
 * - Stop after 2 s unable to send. App processes at most 64 records per
 *   round, at most 10,000 per second (pressure.c late, app flood limit). */
#ifndef PEEBEE_FILM_H
#define PEEBEE_FILM_H
#include <stddef.h>
#include <stdint.h>

#if __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "film messages require little endian"
#endif

/* Inherited by peebee-film. Descriptors 0 to 2 are /dev/null. The app
 * starts the helper with an empty environment and no extra arguments. */
enum { FILM_SOCKET_FD = 3, FILM_BLOCKS_FD = 4, FILM_PICTURES_FD = 5, FILM_SOUND_FD = 6 };
enum { FILM_VERSION = 4, FILM_BYTES = 128, FILM_BLOCK_BYTES = 64 * 1024,
       FILM_LENT = 32, FILM_MAX_TRACKS = 64, FILM_MAX_WIDTH = 8192, FILM_MAX_HEIGHT = 4320,
       FILM_MAX_STRIDE = 65536, FILM_POOL_BYTES = 512 * 1024 * 1024 };
enum {
    FILM_OPEN = 1, FILM_GOAL = 2, FILM_SHOW = 3, FILM_TRACK = 4,
    FILM_HAVE = 5, FILM_NONE = 6, FILM_GROWN = 7, FILM_FREE = 8, FILM_HEARD = 9,
    FILM_KIND = 10, FILM_READY = 11, FILM_NEED = 12, FILM_BACK = 13,
    FILM_PICTURE = 14, FILM_SOUND = 15, FILM_SEAM = 16, FILM_END = 17, FILM_TROUBLE = 18,
    FILM_ROOM = 19
};
enum { FILM_FILE = 0, FILM_HLS = 1 };
enum { FILM_VIDEO = 0, FILM_AUDIO = 1 };  /* cursor and stream type */
enum { FILM_EXACT = 0, FILM_SNAP = 1, FILM_GLANCE = 2 };
enum { FILM_PAST_END = 1, FILM_CHANGED = 2 };  /* NONE, never a network fault */
enum { FILM_YUV420P = 1, FILM_YUV422P = 2, FILM_YUV444P = 3, FILM_NV12 = 4, FILM_P010 = 5 };
enum { FILM_KEY = 1, FILM_FINAL = 2, FILM_FOLLOWING = 4, FILM_DAMAGED = 8,
       /* With FINAL: no picture is at or before the goal, or none that is whole.
        * This is the nearest one, at its real time, which the film takes on. */
       FILM_NEAREST = 16 };
enum { FILM_PROGRESSIVE = 0, FILM_TOP_FIRST = 1, FILM_BOTTOM_FIRST = 2 };
enum { FILM_THIS_RUN = 0, FILM_WHOLE = 1 };
enum { FILM_IO = 1, FILM_CORRUPT = 2, FILM_UNSUPPORTED = 3, FILM_LIMIT = 4, FILM_PROTOCOL = 5 };

typedef struct {
    uint32_t kind, version;
    uint64_t run;
    union {
        uint8_t payload[112];

        /* App to helper. File 0 is the film or the app's numbered playlist.
         * size = -1 if unknown. start_us is in the source clock. Known seams
         * follow OPEN as run-0 SEAM records. The app creates sealed mappings for
         * input blocks, picture slots and the sound ring. Indices start at 0. */
        struct {
            int64_t size, start_us;
            uint32_t growing, source, start_known, seams;
            uint32_t blocks, pictures, picture_bytes, sound_frames;
            uint32_t max_width, max_height;
        } open;
        /* OPEN with pictures and picture_bytes both zero reserves FILM_POOL_BYTES
         * on fd 5. After KIND send ROOM once on run 0, before the first
         * picture. READY does not wait for ROOM. Fixed OPEN slots still
         * work for the first trial. */
        struct { uint32_t pictures, picture_bytes; } room;
        /* voice increases on every GOAL and TRACK. -1 for no byte hint or
         * default sound track. show = 0 prepares until SHOW for this run.
         * SHOW has no payload. Only SNAP uses slack_us. */
        struct {
            uint64_t voice;
            int64_t at_us, byte_hint, slack_us;
            uint32_t mode, show;
            int32_t track;
        } goal;
        struct { uint64_t voice; int64_t at_us; int32_t track; } track;
        /* Each HAVE gets an increasing nonzero loan, even for the same slot.
         * valid is a prefix in bytes, never over FILM_BLOCK_BYTES. Its
         * contents cannot change until all loans on this slot are back. */
        struct {
            uint64_t loan, block;
            uint32_t cursor, file, slot, valid, eof;
        } have;
        struct { uint64_t block; uint32_t cursor, file, reason; } none;
        struct { int64_t size; uint32_t file; } grown;
        struct { uint64_t picture; } release;
        struct { uint64_t place; } heard;  /* exclusive end of released frames */

        /* Helper to app. Codec is a little-endian FourCC. Language is three
         * ISO 639-2 letters packed low byte first. Zero means unknown.
         * Rotation clockwise in degrees. Colour numbers use H.273, range
         * 0 unspecified, 1 limited, 2 full. */
        struct {
            int64_t duration_us, start_us;
            uint32_t stream, type, codec, language, width, height, sar_num, sar_den;
            uint32_t rotation, matrix, range, primaries, transfer;
        } track_info;
        struct { uint32_t tracks, seekable; } ready;
        /* Stream from here. Replaces this cursor's earlier NEED regardless
         * of run. Neither a new GOAL nor BACK changes the requested bytes. */
        struct { uint64_t byte; uint32_t cursor, file; } need;
        /* Exactly once, even for stale HAVE. unread: it came too late. */
        struct { uint64_t loan; uint32_t unread; } back;
        /* picture increases from 1. FREE once by number even for old runs.
         * FREE after the screen copies it. Reuse a slot only after both FREE and decoder release. Offsets
         * are bytes from slot start, strides positive bytes in Y/U/V order.
         * NV12/P010 use Y, UV, unused. Above 8 bits use little-endian 16-bit
         * samples, low bits for planar, high for P010. Crop is pixels
         * removed from each edge. KEY and FINAL may appear together. */
        struct {
            uint64_t picture;
            int64_t at_us, duration_us;
            uint32_t slot, offset[3], stride[3], width, height;
            uint32_t left, top, right, bottom, sar_num, sar_den;
            uint16_t rotation;
            uint8_t layout, bits, matrix, range, primaries, transfer, field, flags;
        } picture;
        /* Absolute stereo frame counts since helper start, across seeks and
         * track switches. 48 kHz interleaved f32. HEARD releases [0, place). */
        struct { uint64_t voice; int64_t at_us; uint64_t place; uint32_t frames; } sound;
        struct { uint64_t byte; int64_t before_us, after_us; uint32_t file; } seam;
        struct { uint32_t cursor; } end;
        struct { uint32_t scope, code; } trouble;
    };
} FilmMessage;

_Static_assert(sizeof(FilmMessage) == FILM_BYTES, "film record size");
_Static_assert(offsetof(FilmMessage, run) == 8, "run");
_Static_assert(offsetof(FilmMessage, payload) == 16, "payload");
_Static_assert(offsetof(FilmMessage, room.pictures) == 16, "slot count");
_Static_assert(offsetof(FilmMessage, room.picture_bytes) == 20, "slot size");
_Static_assert(offsetof(FilmMessage, goal.mode) == 48, "goal mode");
_Static_assert(offsetof(FilmMessage, have.valid) == 44, "valid bytes");
_Static_assert(offsetof(FilmMessage, picture.slot) == 40, "picture slot");
_Static_assert(offsetof(FilmMessage, picture.flags) == 109, "picture flags");
_Static_assert(offsetof(FilmMessage, sound.frames) == 40, "sound length");
#endif
