// Only the subtitle worker uses this renderer. Keep the plain text path on hosts without libass.
#include <dlfcn.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// Stable prefix of ASS_Image in libass ABI 9. Each layer is an alpha mask in video pixels.
typedef struct Layer {
    int w, h, stride;
    uint8_t *bitmap;
    uint32_t color;
    int x, y;
    struct Layer *next;
} Layer;

static void *library, *renderer, *track;
static Layer *layers;
static int left, top, width, height, last_w, last_h, last_size, last_lift;
static void *(*library_init)(void);
static void (*set_message_cb)(void *, void (*)(int,const char *,va_list,void *), void *);
static void *(*renderer_init)(void *);
static void (*renderer_done)(void *);
static void (*library_done)(void *);
static void (*set_fonts)(void *, const char *, const char *, int, const char *, int);
static void (*set_frame_size)(void *,int,int);
static void (*set_storage_size)(void *,int,int);
static void (*set_cache_limits)(void *,int,int);
static void (*set_font_scale)(void *,double);
static void (*set_line_position)(void *,double);
static void (*set_selective_style_override_enabled)(void *,int);
static void *(*read_memory)(void *,char *,size_t,const char *);
static void (*free_track)(void *);
static Layer *(*render_frame)(void *,void *,long long,int *);

static int bind_ass(void) {
#ifdef __APPLE__
    void *lib = dlopen("/opt/homebrew/opt/libass/lib/libass.9.dylib", RTLD_NOW | RTLD_LOCAL);
#else
    void *lib = dlopen("libass.so.9", RTLD_NOW | RTLD_LOCAL);
#endif
    if (!lib) return 0;
#define LOAD(f) if (!(f = dlsym(lib, "ass_" #f))) { dlclose(lib); return 0; }
    LOAD(library_init)
    LOAD(set_message_cb)
    LOAD(renderer_init)
    LOAD(renderer_done)
    LOAD(library_done)
    LOAD(set_fonts)
    LOAD(set_frame_size)
    LOAD(set_storage_size)
    LOAD(set_cache_limits)
    LOAD(set_font_scale)
    LOAD(set_line_position)
    LOAD(set_selective_style_override_enabled)
    LOAD(read_memory)
    LOAD(free_track)
    LOAD(render_frame)
#undef LOAD
    return 1;
}

static void quiet(int level, const char *message, va_list args, void *user) {
    (void)level; (void)message; (void)args; (void)user;
}

static uint64_t load(const uint8_t *source, uint64_t n) {
    static int available;
    if (track) free_track(track);
    if (renderer) renderer_done(renderer);
    if (library) library_done(library);
    track = renderer = library = NULL;
    layers = NULL;
    last_w = last_h = last_size = last_lift = 0;
    if (!source || !n || n > 16*1024*1024) return 0;
    if (!available) available = bind_ass() ? 1 : -1;
    if (available < 0 || !(library = library_init())) return 0;
    set_message_cb(library, quiet, NULL);
    char *script = malloc(n+1);
    if (!script) { library_done(library); library = NULL; return 0; }
    memcpy(script, source, n);
    script[n] = 0;
    track = read_memory(library, script, n, NULL);
    free(script);
    if (!track || !(renderer = renderer_init(library))) {
        if (track) { free_track(track); track = NULL; }
        library_done(library);
        library = NULL;
        return 0;
    }
    set_cache_limits(renderer, 1000, 32);
    set_fonts(renderer, NULL, "Arial", 1, NULL, 1);
    // ASS_OVERRIDE_BIT_SELECTIVE_FONT_SCALE keeps typeset signs at their authored size.
    set_selective_style_override_enabled(renderer, 2);
    return 1;
}

static uint64_t frame(uint64_t w, uint64_t h, int64_t ms, uint64_t size, uint64_t lift, uint64_t *box, uint64_t count) {
    if (!renderer || !track || !box || !w || !h || w > 4096 || h > 4096 || count < 4) return 0;
    int changed = 0;
    if (last_w != (int)w || last_h != (int)h) {
        set_frame_size(renderer, w, h);
        set_storage_size(renderer, w, h);
        last_w = w;
        last_h = h;
    }
    if (last_size != (int)size) set_font_scale(renderer, (last_size = size) * 1.25 / 100.0);
    if (last_lift != (int)lift) set_line_position(renderer, last_lift = lift);
    layers = render_frame(renderer, track, ms, &changed);
    if (!changed) return 0;
    left = w;
    top = h;
    int right = 0, bottom = 0;
    for (Layer *l = layers; l; l = l->next) {
        if (l->w <= 0 || l->h <= 0) continue;
        if (!l->bitmap || l->x < 0 || l->y < 0 || l->w > last_w-l->x || l->h > last_h-l->y || l->stride < l->w) {
            layers = NULL;
            right = 0;
            break;
        }
        if (l->x < left) left = l->x;
        if (l->y < top) top = l->y;
        if (l->x+l->w > right) right = l->x+l->w;
        if (l->y+l->h > bottom) bottom = l->y+l->h;
    }
    width = right ? right-left : 0;
    height = right ? bottom-top : 0;
    box[0] = left; box[1] = top; box[2] = width; box[3] = height;
    return 1;
}

// Blend the masks in script order into the window's straight-alpha RGBA format.
static void copy_masks(uint8_t *pixels, uint64_t n) {
    if (!pixels || !layers || !width || !height || n != (uint64_t)width*height*4) return;
    for (Layer *l = layers; l; l = l->next) {
        if (l->w <= 0 || l->h <= 0 || !l->bitmap) continue;
        unsigned opacity = 255 - (l->color & 255);
        for (int y = 0; y < l->h; y++) {
            const uint8_t *mask = l->bitmap + (size_t)y*l->stride;
            uint8_t *p = pixels + ((size_t)(l->y-top+y)*(size_t)width + (size_t)(l->x-left))*4;
            for (int x = 0; x < l->w; x++, p += 4) {
                unsigned a = (mask[x]*opacity+127)/255;
                if (!a) continue;
                unsigned b = (p[3]*(255-a)+127)/255;
                for (int k = 0; k < 3; k++) {
                    unsigned color = (l->color >> (24-8*k)) & 255;
                    p[k] = (color*a+p[k]*b+(a+b)/2)/(a+b);
                }
                p[3] = a+b;
            }
        }
    }
}

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

uint64_t peebee_screen_ass_load(const uint8_t *source, uint64_t n) {
    pthread_mutex_lock(&lock);
    uint64_t ok = load(source, n);
    pthread_mutex_unlock(&lock);
    return ok;
}

uint64_t peebee_screen_ass_frame(uint64_t w, uint64_t h, int64_t ms, uint64_t size, uint64_t lift, uint64_t *box, uint64_t count) {
    pthread_mutex_lock(&lock);
    uint64_t changed = frame(w, h, ms, size, lift, box, count);
    pthread_mutex_unlock(&lock);
    return changed;
}

void peebee_screen_ass_copy(uint8_t *pixels, uint64_t n) {
    pthread_mutex_lock(&lock);
    copy_masks(pixels, n);
    pthread_mutex_unlock(&lock);
}
