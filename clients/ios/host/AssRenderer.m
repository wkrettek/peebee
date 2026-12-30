#import "AssRenderer.h"

#if __has_include(<Libass/ass/ass.h>)
#include <Libass/ass/ass.h>

static void quiet(int level, const char *message, va_list args, void *user) {}

@implementation AssRenderer {
    ASS_Library *library;
    ASS_Track *track;
    ASS_Renderer *renderer;
}

- (instancetype)initWithScript:(NSData *)script {
    if (!(self = [super init]) || !script.length || script.length > 16 * 1024 * 1024) return nil;
    library = ass_library_init();
    if (!library) return nil;
    ass_set_message_cb(library, quiet, NULL);
    ass_set_extract_fonts(library, 1);
    NSMutableData *buffer = [script mutableCopy];
    [buffer appendBytes:"" length:1];
    track = ass_read_memory(library, buffer.mutableBytes, script.length, NULL);
    if (!track || !track->n_events) return nil;
    renderer = ass_renderer_init(library);
    if (!renderer) return nil;
    ass_set_cache_limits(renderer, 1000, 32);
    ass_set_fonts(renderer, NULL, "Arial", ASS_FONTPROVIDER_CORETEXT, NULL, 1);
    ass_set_selective_style_override_enabled(renderer, ASS_OVERRIDE_BIT_SELECTIVE_FONT_SCALE);
    return self;
}

- (void)dealloc {
    CGImageRelease(_image);
    if (track) ass_free_track(track);
    if (renderer) ass_renderer_done(renderer);
    if (library) ass_library_done(library);
}

// Libass masks have inverted color alpha. Core Graphics uses premultiplied RGBA.
static void blend(ASS_Image *layer, uint8_t *pixels, size_t stride) {
    unsigned color = layer->color, opacity = 255 - (color & 255);
    for (int y = 0; y < layer->h; y++) {
        const uint8_t *mask = layer->bitmap + (size_t)y * layer->stride;
        uint8_t *p = pixels + y * stride;
        for (int x = 0; x < layer->w; x++, p += 4) {
            unsigned a = (mask[x] * opacity + 127) / 255;
            if (!a) continue;
            for (int k = 0; k < 3; k++) {
                unsigned channel = (color >> (24 - 8 * k)) & 255;
                p[k] = (channel * a + p[k] * (255 - a) + 127) / 255;
            }
            p[3] = a + (p[3] * (255 - a) + 127) / 255;
        }
    }
}

- (BOOL)renderAt:(int64_t)milliseconds width:(int)w height:(int)h scale:(double)fontScale {
    if (w < 1 || h < 1 || w > 2560 || h > 2560) return NO;
    ass_set_frame_size(renderer, w, h);
    ass_set_storage_size(renderer, _videoSize.width, _videoSize.height);
    ass_set_font_scale(renderer, 1.25 * fontScale);
    int changed = 0;
    ASS_Image *layers = ass_render_frame(renderer, track, milliseconds, &changed);
    if (!changed) return NO;
    CGImageRelease(_image);
    _image = NULL;
    _rect = CGRectNull;
    for (ASS_Image *l = layers; l; l = l->next) {
        if (l->w <= 0 || l->h <= 0) continue;
        if (!l->bitmap || l->stride < l->w || l->dst_x < 0 || l->dst_y < 0 ||
            l->w > w - l->dst_x || l->h > h - l->dst_y) return YES;
        _rect = CGRectUnion(_rect, CGRectMake(l->dst_x, l->dst_y, l->w, l->h));
    }
    if (CGRectIsNull(_rect)) return YES;
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(NULL, _rect.size.width, _rect.size.height, 8, 0,
                                                space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!context) return YES;
    uint8_t *pixels = CGBitmapContextGetData(context);
    size_t stride = CGBitmapContextGetBytesPerRow(context);
    for (ASS_Image *l = layers; l; l = l->next) {
        if (l->w <= 0 || l->h <= 0) continue;
        size_t x = l->dst_x - _rect.origin.x, y = l->dst_y - _rect.origin.y;
        blend(l, pixels + y * stride + x * 4, stride);
    }
    _image = CGBitmapContextCreateImage(context);
    CGContextRelease(context);
    return YES;
}
@end
#else
@implementation AssRenderer
- (instancetype)initWithScript:(NSData *)script { return nil; }
- (BOOL)renderAt:(int64_t)milliseconds width:(int)w height:(int)h scale:(double)scale { return NO; }
@end
#endif
