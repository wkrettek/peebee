/* Runtime dlopen shim for VA-API and libdrm.
 *
 * Keeps libva.so.2, libva-drm.so.2, and libdrm.so.2 out of DT_NEEDED so the
 * unified decoder binary runs cleanly on systems without VA-API installed and
 * never loads GPU libraries in strict CPU-only sandbox mode.
 *
 * Uses RTLD_LAZY | RTLD_LOCAL (never RTLD_DEEPBIND) and checks RTLD_NEXT first
 * for libdrm symbols so LD_PRELOAD test drivers (false_drv_video.so) work. */
#define _GNU_SOURCE
#include "va_shim.h"
#include <dlfcn.h>
#include <stddef.h>
#include <va/va.h>
#include <va/va_drm.h>
#include <xf86drm.h>

static int load_state;

/* libdrm.so.2 */
static void (*p_drmFreeDevice)(drmDevicePtr *device);
static void (*p_drmFreeVersion)(drmVersionPtr);
static int (*p_drmGetDevice)(int fd, drmDevicePtr *device);
static int (*p_drmGetNodeTypeFromFd)(int fd);
static char *(*p_drmGetRenderDeviceNameFromFd)(int fd);
static drmVersionPtr (*p_drmGetVersion)(int fd);

/* libva-drm.so.2 */
static VADisplay (*p_vaGetDisplayDRM)(int fd);

/* libva.so.2 */
static VAStatus (*p_vaAcquireBufferHandle)(VADisplay, VABufferID, VABufferInfo *);
static VAStatus (*p_vaBeginPicture)(VADisplay, VAContextID, VASurfaceID);
static VAStatus (*p_vaCreateBuffer)(VADisplay, VAContextID, VABufferType, unsigned int, unsigned int, void *, VABufferID *);
static VAStatus (*p_vaCreateConfig)(VADisplay, VAProfile, VAEntrypoint, VAConfigAttrib *, int, VAConfigID *);
static VAStatus (*p_vaCreateContext)(VADisplay, VAConfigID, int, int, int, VASurfaceID *, int, VAContextID *);
static VAStatus (*p_vaCreateImage)(VADisplay, VAImageFormat *, int, int, VAImage *);
static VAStatus (*p_vaCreateSurfaces)(VADisplay, unsigned int, unsigned int, unsigned int, VASurfaceID *, unsigned int, VASurfaceAttrib *, unsigned int);
static VAStatus (*p_vaDeriveImage)(VADisplay, VASurfaceID, VAImage *);
static VAStatus (*p_vaDestroyBuffer)(VADisplay, VABufferID);
static VAStatus (*p_vaDestroyConfig)(VADisplay, VAConfigID);
static VAStatus (*p_vaDestroyContext)(VADisplay, VAContextID);
static VAStatus (*p_vaDestroyImage)(VADisplay, VAImageID);
static VAStatus (*p_vaDestroySurfaces)(VADisplay, VASurfaceID *, int);
static VAStatus (*p_vaEndPicture)(VADisplay, VAContextID);
static const char *(*p_vaErrorStr)(VAStatus);
static VAStatus (*p_vaExportSurfaceHandle)(VADisplay, VASurfaceID, uint32_t, uint32_t, void *);
static VAStatus (*p_vaGetImage)(VADisplay, VASurfaceID, int, int, unsigned int, unsigned int, VAImageID);
static VAStatus (*p_vaInitialize)(VADisplay, int *, int *);
static VAStatus (*p_vaMapBuffer)(VADisplay, VABufferID, void **);
#if VA_CHECK_VERSION(1, 21, 0)
static VAStatus (*p_vaMapBuffer2)(VADisplay, VABufferID, void **, uint32_t);
#endif
static int (*p_vaMaxNumImageFormats)(VADisplay);
static int (*p_vaMaxNumProfiles)(VADisplay);
static VAStatus (*p_vaPutImage)(VADisplay, VASurfaceID, VAImageID, int, int, unsigned int, unsigned int, int, int, unsigned int, unsigned int);
static VAStatus (*p_vaQueryConfigProfiles)(VADisplay, VAProfile *, int *);
static VAStatus (*p_vaQueryImageFormats)(VADisplay, VAImageFormat *, int *);
static VAStatus (*p_vaQuerySurfaceAttributes)(VADisplay, VAConfigID, VASurfaceAttrib *, unsigned int *);
static const char *(*p_vaQueryVendorString)(VADisplay);
static VAStatus (*p_vaReleaseBufferHandle)(VADisplay, VABufferID);
static VAStatus (*p_vaRenderPicture)(VADisplay, VAContextID, VABufferID *, int);
static VAStatus (*p_vaSetDriverName)(VADisplay, char *);
static VAMessageCallback (*p_vaSetErrorCallback)(VADisplay, VAMessageCallback, void *);
static VAMessageCallback (*p_vaSetInfoCallback)(VADisplay, VAMessageCallback, void *);
static VAStatus (*p_vaSyncSurface)(VADisplay, VASurfaceID);
static VAStatus (*p_vaTerminate)(VADisplay);
static VAStatus (*p_vaUnmapBuffer)(VADisplay, VABufferID);

#define LOAD_SYM(handle, sym) do { *(void **)(&p_##sym) = dlsym((handle), #sym); } while (0)
#define LOAD_DRM(handle, sym) do { \
    void *fn = dlsym(RTLD_NEXT, #sym); \
    if (!fn) fn = dlsym((handle), #sym); \
    *(void **)(&p_##sym) = fn; \
} while (0)

int peebee_va_load(void) {
    if (load_state) return load_state > 0;
    void *h_va = dlopen("libva.so.2", RTLD_LAZY | RTLD_LOCAL);
    void *h_vadrm = h_va ? dlopen("libva-drm.so.2", RTLD_LAZY | RTLD_LOCAL) : NULL;
    void *h_drm = h_vadrm ? dlopen("libdrm.so.2", RTLD_LAZY | RTLD_LOCAL) : NULL;
    if (!h_va || !h_vadrm || !h_drm) {
        if (h_drm) dlclose(h_drm);
        if (h_vadrm) dlclose(h_vadrm);
        if (h_va) dlclose(h_va);
        load_state = -1;
        return 0;
    }

    LOAD_DRM(h_drm, drmFreeDevice);
    LOAD_DRM(h_drm, drmFreeVersion);
    LOAD_DRM(h_drm, drmGetDevice);
    LOAD_DRM(h_drm, drmGetNodeTypeFromFd);
    LOAD_DRM(h_drm, drmGetRenderDeviceNameFromFd);
    LOAD_DRM(h_drm, drmGetVersion);

    LOAD_SYM(h_vadrm, vaGetDisplayDRM);

    LOAD_SYM(h_va, vaAcquireBufferHandle);
    LOAD_SYM(h_va, vaBeginPicture);
    LOAD_SYM(h_va, vaCreateBuffer);
    LOAD_SYM(h_va, vaCreateConfig);
    LOAD_SYM(h_va, vaCreateContext);
    LOAD_SYM(h_va, vaCreateImage);
    LOAD_SYM(h_va, vaCreateSurfaces);
    LOAD_SYM(h_va, vaDeriveImage);
    LOAD_SYM(h_va, vaDestroyBuffer);
    LOAD_SYM(h_va, vaDestroyConfig);
    LOAD_SYM(h_va, vaDestroyContext);
    LOAD_SYM(h_va, vaDestroyImage);
    LOAD_SYM(h_va, vaDestroySurfaces);
    LOAD_SYM(h_va, vaEndPicture);
    LOAD_SYM(h_va, vaErrorStr);
    LOAD_SYM(h_va, vaExportSurfaceHandle);
    LOAD_SYM(h_va, vaGetImage);
    LOAD_SYM(h_va, vaInitialize);
    LOAD_SYM(h_va, vaMapBuffer);
#if VA_CHECK_VERSION(1, 21, 0)
    LOAD_SYM(h_va, vaMapBuffer2);
#endif
    LOAD_SYM(h_va, vaMaxNumImageFormats);
    LOAD_SYM(h_va, vaMaxNumProfiles);
    LOAD_SYM(h_va, vaPutImage);
    LOAD_SYM(h_va, vaQueryConfigProfiles);
    LOAD_SYM(h_va, vaQueryImageFormats);
    LOAD_SYM(h_va, vaQuerySurfaceAttributes);
    LOAD_SYM(h_va, vaQueryVendorString);
    LOAD_SYM(h_va, vaReleaseBufferHandle);
    LOAD_SYM(h_va, vaRenderPicture);
    LOAD_SYM(h_va, vaSetDriverName);
    LOAD_SYM(h_va, vaSetErrorCallback);
    LOAD_SYM(h_va, vaSetInfoCallback);
    LOAD_SYM(h_va, vaSyncSurface);
    LOAD_SYM(h_va, vaTerminate);
    LOAD_SYM(h_va, vaUnmapBuffer);

    if (!p_vaGetDisplayDRM || !p_vaInitialize || !p_vaTerminate || !p_vaCreateConfig ||
        !p_vaCreateContext || !p_vaCreateSurfaces || !p_vaBeginPicture ||
        !p_vaRenderPicture || !p_vaEndPicture || !p_vaSyncSurface ||
        !p_drmGetVersion || !p_drmFreeVersion) {
        p_drmFreeDevice = NULL; p_drmFreeVersion = NULL; p_drmGetDevice = NULL;
        p_drmGetNodeTypeFromFd = NULL; p_drmGetRenderDeviceNameFromFd = NULL; p_drmGetVersion = NULL;
        p_vaGetDisplayDRM = NULL; p_vaAcquireBufferHandle = NULL; p_vaBeginPicture = NULL;
        p_vaCreateBuffer = NULL; p_vaCreateConfig = NULL; p_vaCreateContext = NULL;
        p_vaCreateImage = NULL; p_vaCreateSurfaces = NULL; p_vaDeriveImage = NULL;
        p_vaDestroyBuffer = NULL; p_vaDestroyConfig = NULL; p_vaDestroyContext = NULL;
        p_vaDestroyImage = NULL; p_vaDestroySurfaces = NULL; p_vaEndPicture = NULL;
        p_vaErrorStr = NULL; p_vaExportSurfaceHandle = NULL; p_vaGetImage = NULL;
        p_vaInitialize = NULL; p_vaMapBuffer = NULL;
#if VA_CHECK_VERSION(1, 21, 0)
        p_vaMapBuffer2 = NULL;
#endif
        p_vaMaxNumImageFormats = NULL; p_vaMaxNumProfiles = NULL; p_vaPutImage = NULL;
        p_vaQueryConfigProfiles = NULL; p_vaQueryImageFormats = NULL; p_vaQuerySurfaceAttributes = NULL;
        p_vaQueryVendorString = NULL; p_vaReleaseBufferHandle = NULL; p_vaRenderPicture = NULL;
        p_vaSetDriverName = NULL; p_vaSetErrorCallback = NULL; p_vaSetInfoCallback = NULL;
        p_vaSyncSurface = NULL; p_vaTerminate = NULL; p_vaUnmapBuffer = NULL;
        dlclose(h_drm);
        dlclose(h_vadrm);
        dlclose(h_va);
        load_state = -1;
        return 0;
    }
    load_state = 1;
    return 1;
}

void drmFreeDevice(drmDevicePtr *device) { if (p_drmFreeDevice) p_drmFreeDevice(device); }
void drmFreeVersion(drmVersionPtr v) { if (p_drmFreeVersion) p_drmFreeVersion(v); }
int drmGetDevice(int fd, drmDevicePtr *device) { return p_drmGetDevice ? p_drmGetDevice(fd, device) : -1; }
int drmGetNodeTypeFromFd(int fd) { return p_drmGetNodeTypeFromFd ? p_drmGetNodeTypeFromFd(fd) : -1; }
char *drmGetRenderDeviceNameFromFd(int fd) { return p_drmGetRenderDeviceNameFromFd ? p_drmGetRenderDeviceNameFromFd(fd) : NULL; }
drmVersionPtr drmGetVersion(int fd) { return p_drmGetVersion ? p_drmGetVersion(fd) : NULL; }

VADisplay vaGetDisplayDRM(int fd) { return p_vaGetDisplayDRM ? p_vaGetDisplayDRM(fd) : NULL; }

VAStatus vaAcquireBufferHandle(VADisplay d, VABufferID b, VABufferInfo *i) {
    return p_vaAcquireBufferHandle ? p_vaAcquireBufferHandle(d, b, i) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaBeginPicture(VADisplay d, VAContextID c, VASurfaceID s) {
    return p_vaBeginPicture ? p_vaBeginPicture(d, c, s) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaCreateBuffer(VADisplay d, VAContextID c, VABufferType t, unsigned int sz, unsigned int n, void *data, VABufferID *out) {
    return p_vaCreateBuffer ? p_vaCreateBuffer(d, c, t, sz, n, data, out) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaCreateConfig(VADisplay d, VAProfile p, VAEntrypoint e, VAConfigAttrib *a, int n, VAConfigID *out) {
    return p_vaCreateConfig ? p_vaCreateConfig(d, p, e, a, n, out) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaCreateContext(VADisplay d, VAConfigID cfg, int w, int h, int flag, VASurfaceID *s, int n, VAContextID *out) {
    return p_vaCreateContext ? p_vaCreateContext(d, cfg, w, h, flag, s, n, out) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaCreateImage(VADisplay d, VAImageFormat *f, int w, int h, VAImage *out) {
    return p_vaCreateImage ? p_vaCreateImage(d, f, w, h, out) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaCreateSurfaces(VADisplay d, unsigned int fmt, unsigned int w, unsigned int h, VASurfaceID *s, unsigned int n, VASurfaceAttrib *a, unsigned int na) {
    return p_vaCreateSurfaces ? p_vaCreateSurfaces(d, fmt, w, h, s, n, a, na) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaDeriveImage(VADisplay d, VASurfaceID s, VAImage *out) {
    return p_vaDeriveImage ? p_vaDeriveImage(d, s, out) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaDestroyBuffer(VADisplay d, VABufferID b) {
    return p_vaDestroyBuffer ? p_vaDestroyBuffer(d, b) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaDestroyConfig(VADisplay d, VAConfigID c) {
    return p_vaDestroyConfig ? p_vaDestroyConfig(d, c) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaDestroyContext(VADisplay d, VAContextID c) {
    return p_vaDestroyContext ? p_vaDestroyContext(d, c) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaDestroyImage(VADisplay d, VAImageID i) {
    return p_vaDestroyImage ? p_vaDestroyImage(d, i) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaDestroySurfaces(VADisplay d, VASurfaceID *s, int n) {
    return p_vaDestroySurfaces ? p_vaDestroySurfaces(d, s, n) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaEndPicture(VADisplay d, VAContextID c) {
    return p_vaEndPicture ? p_vaEndPicture(d, c) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
const char *vaErrorStr(VAStatus err) {
    return p_vaErrorStr ? p_vaErrorStr(err) : "VA-API unavailable";
}
VAStatus vaExportSurfaceHandle(VADisplay d, VASurfaceID s, uint32_t mt, uint32_t flags, void *desc) {
    return p_vaExportSurfaceHandle ? p_vaExportSurfaceHandle(d, s, mt, flags, desc) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaGetImage(VADisplay d, VASurfaceID s, int x, int y, unsigned int w, unsigned int h, VAImageID i) {
    return p_vaGetImage ? p_vaGetImage(d, s, x, y, w, h, i) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaInitialize(VADisplay d, int *maj, int *min) {
    return p_vaInitialize ? p_vaInitialize(d, maj, min) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaMapBuffer(VADisplay d, VABufferID b, void **pbuf) {
    return p_vaMapBuffer ? p_vaMapBuffer(d, b, pbuf) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
#if VA_CHECK_VERSION(1, 21, 0)
VAStatus vaMapBuffer2(VADisplay d, VABufferID b, void **pbuf, uint32_t flags) {
    if (p_vaMapBuffer2) return p_vaMapBuffer2(d, b, pbuf, flags);
    (void)flags;
    return p_vaMapBuffer ? p_vaMapBuffer(d, b, pbuf) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
#endif
int vaMaxNumImageFormats(VADisplay d) {
    return p_vaMaxNumImageFormats ? p_vaMaxNumImageFormats(d) : 0;
}
int vaMaxNumProfiles(VADisplay d) {
    return p_vaMaxNumProfiles ? p_vaMaxNumProfiles(d) : 0;
}
VAStatus vaPutImage(VADisplay d, VASurfaceID s, VAImageID i, int sx, int sy, unsigned int sw, unsigned int sh, int dx, int dy, unsigned int dw, unsigned int dh) {
    return p_vaPutImage ? p_vaPutImage(d, s, i, sx, sy, sw, sh, dx, dy, dw, dh) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaQueryConfigProfiles(VADisplay d, VAProfile *pl, int *n) {
    return p_vaQueryConfigProfiles ? p_vaQueryConfigProfiles(d, pl, n) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaQueryImageFormats(VADisplay d, VAImageFormat *fl, int *n) {
    return p_vaQueryImageFormats ? p_vaQueryImageFormats(d, fl, n) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaQuerySurfaceAttributes(VADisplay d, VAConfigID c, VASurfaceAttrib *a, unsigned int *n) {
    return p_vaQuerySurfaceAttributes ? p_vaQuerySurfaceAttributes(d, c, a, n) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
const char *vaQueryVendorString(VADisplay d) {
    return p_vaQueryVendorString ? p_vaQueryVendorString(d) : NULL;
}
VAStatus vaReleaseBufferHandle(VADisplay d, VABufferID b) {
    return p_vaReleaseBufferHandle ? p_vaReleaseBufferHandle(d, b) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaRenderPicture(VADisplay d, VAContextID c, VABufferID *b, int n) {
    return p_vaRenderPicture ? p_vaRenderPicture(d, c, b, n) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaSetDriverName(VADisplay d, char *name) {
    return p_vaSetDriverName ? p_vaSetDriverName(d, name) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAMessageCallback vaSetErrorCallback(VADisplay d, VAMessageCallback cb, void *ctx) {
    return p_vaSetErrorCallback ? p_vaSetErrorCallback(d, cb, ctx) : NULL;
}
VAMessageCallback vaSetInfoCallback(VADisplay d, VAMessageCallback cb, void *ctx) {
    return p_vaSetInfoCallback ? p_vaSetInfoCallback(d, cb, ctx) : NULL;
}
VAStatus vaSyncSurface(VADisplay d, VASurfaceID s) {
    return p_vaSyncSurface ? p_vaSyncSurface(d, s) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaTerminate(VADisplay d) {
    return p_vaTerminate ? p_vaTerminate(d) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
VAStatus vaUnmapBuffer(VADisplay d, VABufferID b) {
    return p_vaUnmapBuffer ? p_vaUnmapBuffer(d, b) : (VAStatus)VA_STATUS_ERROR_UNKNOWN;
}
