// Draw into the UI's render pass, before the controls. Each in-flight frame has its own three planes.
static id<MTLRenderPipelineState> screen_pipeline;
static id<MTLTexture> planes[RING_COUNT][3], colour_table;
static uint64_t uploaded[RING_COUNT];
static uint32_t table_light;

static bool screen_start(id<MTLDevice> device) {
    static const char source[] = {
#embed "screen.metal.inc" suffix(,)
        0
    };
    NSError *error = nil;
    id<MTLLibrary> library = [device newLibraryWithSource:@(source) options:nil error:&error];
    if (library) {
        MTLRenderPipelineDescriptor *desc = [MTLRenderPipelineDescriptor new];
        desc.vertexFunction = [library newFunctionWithName:@"film_vertex"];
        desc.fragmentFunction = [library newFunctionWithName:@"film_colour"];
        desc.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm_sRGB;
        screen_pipeline = [device newRenderPipelineStateWithDescriptor:desc error:&error];
    }
    if (!screen_pipeline) fprintf(stderr, "peebee: Metal film shader: %s\n", error.localizedDescription.UTF8String);
    return screen_pipeline != nil;
}

static bool screen_draw(id<MTLRenderCommandEncoder> enc, id<MTLTexture> target, uint32_t slot) {
    Screen *s = &the_screen;
    if (!s->here || !s->yuv || target.width == 0 || target.height == 0) return false;
    id<MTLDevice> device = target.device;
    if (!screen_pipeline && !screen_start(device)) return false;
    if (!colour_table || table_light != s->light) {
        uint32_t n = s->light ? SCREEN_STEPS : 1;
        MTLTextureDescriptor *desc = [MTLTextureDescriptor new];
        desc.textureType = MTLTextureType3D;
        desc.pixelFormat = MTLPixelFormatRGBA16Unorm;
        desc.width = desc.height = desc.depth = n;
        desc.storageMode = MTLStorageModeShared;
        colour_table = [device newTextureWithDescriptor:desc];
        if (!colour_table) return false;
        if (s->light) {
            [colour_table replaceRegion:MTLRegionMake3D(0, 0, 0, n, n, n) mipmapLevel:0 slice:0
                              withBytes:s->table bytesPerRow:8 * n bytesPerImage:8 * n * n];
        }
        table_light = s->light;
    }
    if (!planes[slot][0] || uploaded[slot] != s->id) {
        const uint8_t *from = s->yuv;
        for (int i = 0; i < 3; i++) {
            uint32_t w = i ? s->cw : s->w, h = i ? s->ch : s->h;
            id<MTLTexture> texture = planes[slot][i];
            if (texture.width != w || texture.height != h) {
                MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm width:w height:h mipmapped:NO];
                desc.storageMode = MTLStorageModeShared;
                texture = [device newTextureWithDescriptor:desc];
                if (!texture) return false;
                planes[slot][i] = texture;
            }
            [texture replaceRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0 withBytes:from bytesPerRow:w];
            from += (size_t)w * h;
        }
        uploaded[slot] = s->id;
    }
    float u[16];
    screen_uniforms(s, target.width, target.height, u);
    [enc setRenderPipelineState:screen_pipeline];
    [enc setVertexBytes:u length:sizeof u atIndex:0];
    [enc setFragmentBytes:u length:sizeof u atIndex:0];
    for (int i = 0; i < 3; i++) [enc setFragmentTexture:planes[slot][i] atIndex:i];
    [enc setFragmentTexture:colour_table atIndex:3];
    [enc drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4];
    return true;
}

static void screen_forget(void) {
    for (int k = 0; k < RING_COUNT; k++) {
        for (int i = 0; i < 3; i++) planes[k][i] = nil;
        uploaded[k] = 0;
    }
    colour_table = nil;
    free(the_screen.table);
    free(the_screen.yuv);
    the_screen = (Screen){0};
}

// Let Pace use the film clock. A variable refresh display has no fixed grid.
uint64_t peebee_screen_grid(uint64_t *to, uint64_t room) { (void)to; (void)room; return 0; }

#include "../mac/icon.h"

void peebee_screen_font(const uint8_t *at, uint64_t len) {
    (void)at; (void)len;
    if (!NSBundle.mainBundle.bundleIdentifier) NSApp.applicationIconImage = peebee_icon();
}
