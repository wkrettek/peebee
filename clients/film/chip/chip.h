/* Hardware decoding through VA-API, enabled only when the decoder is started with --chip.
 *
 * The chip decodes, and each picture that is shown is copied into its slot as NV12 or P010. Whatever the chip can't do or gets
 * wrong is done by the processor instead, in this same helper, from the same goal on and for the rest of the film: the app
 * notices nothing. Only a driver that crashes or hangs takes the helper along. A helper with a chip that died must not be
 * started again for this film. The app respawns the CPU-only decoder then.
 *
 * No driver is trusted. Landlock restricts reads to system and driver paths before the driver is loaded (so driver init
 * threads inherit it), and seccomp then blocks starting programs, reaching the network, or changing files across every thread.
 * It has more freedom than the plain helper's decoders all the same, because nobody knows what each driver calls. */
#ifndef PEEBEE_FILM_CHIP_H
#define PEEBEE_FILM_CHIP_H
#include <stdlib.h>
#include <libavutil/hwcontext.h>
#include "../va_shim.h"
#include "confine.h"

/* Nothing that a chip does for one picture takes this long. */
enum { CHIP_PATIENCE_MS = 1500 };

/* `chip_broken`: something went wrong just now, and the jump has to be done over. */
static AVBufferRef *chip;
static int chip_broken;

/* A driver that hangs can't be asked to stop. When time is up, the signal ends the whole helper. */
static void chip_watch(int on) {
    struct itimerval t = { .it_value = { on ? CHIP_PATIENCE_MS / 1000 : 0, on ? CHIP_PATIENCE_MS % 1000 * 1000 : 0 } };
    if (chip) setitimer(ITIMER_REAL, &t, NULL);
}

static void chip_give_up(void) {
    chip_watch(0);
    chip_broken = 1;
    /* Taking a broken driver down could hang or crash, so it is only left alone. */
    chip = NULL;
}

/* The first chip that starts. Without one, this helper is like the plain one. */
static void chip_find(void) {
    /* The app starts the helper without an environment. This is for trying it. */
    const char *only = getenv("PEEBEE_CHIP");
    char path[64];
    for (int i = 128; i < 136 && !chip; ++i) {
        snprintf(path, sizeof path, "/dev/dri/renderD%d", i);
        if (!only && access(path, R_OK | W_OK)) continue;
        struct itimerval t = { .it_value.tv_sec = CHIP_PATIENCE_MS / 1000 + 1 }, none = {0};
        setitimer(ITIMER_REAL, &t, NULL);
        if (av_hwdevice_ctx_create(&chip, AV_HWDEVICE_TYPE_VAAPI, only ? only : path, NULL, 0) < 0) chip = NULL;
        setitimer(ITIMER_REAL, &none, NULL);
        if (only) break;
    }
}

static enum AVPixelFormat chip_format(AVCodecContext *c, const enum AVPixelFormat *offered) {
    (void)c;
    for (; *offered != AV_PIX_FMT_NONE; ++offered) if (*offered == AV_PIX_FMT_VAAPI) return *offered;
    /* It doesn't take this film. The decoder then stops with an error, and the processor gets it. */
    return AV_PIX_FMT_NONE;
}

/* The decoder to use. FFmpeg's own one for AV1 only works with a chip. */
static const AVCodec *chip_decoder(const AVCodec *usual) {
    if (chip && usual && usual->id == AV_CODEC_ID_AV1) {
        const AVCodec *hw = avcodec_find_decoder_by_name("av1");
        if (hw) return hw;
    }
    return usual;
}
static int chip_use(AVCodecContext *c) {
    if (!chip) return 1;
    c->get_format = chip_format;
    /* The one that is kept while the next ones are decoded. */
    c->extra_hw_frames = 4;
    return (c->hw_device_ctx = av_buffer_ref(chip)) != NULL;
}

/* A chip's errors aren't told apart from a damaged film's. The processor finds out what it is. */
static int chip_send_packet(AVCodecContext *c, const AVPacket *p) {
    /* The sound has nothing to do with it. */
    if (!c->hw_device_ctx) return avcodec_send_packet(c, p);
    /* Half a packet, because the next press came while it was read. That says nothing about the chip, and it needn't see it. */
    if (chip && p && (p->flags & AV_PKT_FLAG_CORRUPT)) return AVERROR_INVALIDDATA;
    chip_watch(1);
    int rc = avcodec_send_packet(c, p);
    chip_watch(0);
    if (chip && rc < 0 && rc != AVERROR(EAGAIN)) { chip_give_up(); return AVERROR_EXTERNAL; }
    return rc;
}
static int chip_receive_frame(AVCodecContext *c, AVFrame *f) {
    if (!c->hw_device_ctx) return avcodec_receive_frame(c, f);
    chip_watch(1);
    int rc = avcodec_receive_frame(c, f);
    chip_watch(0);
    if (chip && ((rc < 0 && rc != AVERROR(EAGAIN) && rc != AVERROR_EOF) || (!rc && (f->decode_error_flags || (f->flags & AV_FRAME_FLAG_CORRUPT))))) {
        chip_give_up();
        return AVERROR_EXTERNAL;
    }
    return rc;
}
#define avcodec_send_packet chip_send_packet
#define avcodec_receive_frame chip_receive_frame

static void chip_keep(void *of, uint8_t *data) { (void)of; (void)data; }

/* Copies a picture from the chip into `to`, which has room for `size` bytes. Gives how many it took, or 0. The rows are close
 * together: first the brightness, then both colours in turns. */
static unsigned chip_fetch(const AVFrame *from, uint8_t *to, unsigned size, unsigned *stride, unsigned *colours, int *bits) {
    if (!from->hw_frames_ctx) { chip_give_up(); return 0; }
    enum AVPixelFormat is = ((AVHWFramesContext *)from->hw_frames_ctx->data)->sw_format;
    if ((is != AV_PIX_FMT_NV12 && is != AV_PIX_FMT_P010) || from->crop_left || from->crop_top) { chip_give_up(); return 0; }
    *bits = is == AV_PIX_FMT_P010 ? 10 : 8;
    *stride = ((unsigned)from->width + 1) / 2 * 2 << (*bits > 8);
    *colours = *stride * from->height;
    unsigned took = *colours + *stride * (((unsigned)from->height + 1) / 2);
    if (took > size) return 0;
    AVFrame *slot = av_frame_alloc();
    int rc = -1;
    /* The slot stays the app's. Without an owner FFmpeg would take new memory. */
    if (slot && (slot->buf[0] = av_buffer_create(to, took, chip_keep, NULL, 0))) {
        slot->format = is;
        slot->width = from->width;
        slot->height = from->height;
        slot->data[0] = to;
        slot->data[1] = to + *colours;
        slot->linesize[0] = slot->linesize[1] = *stride;
        chip_watch(1);
        rc = av_hwframe_transfer_data(slot, from, 0);
        chip_watch(0);
    }
    av_frame_free(&slot);
    if (rc < 0) { chip_give_up(); return 0; }
    return took;
}
#endif
