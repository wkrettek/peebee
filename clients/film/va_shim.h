#ifndef PEEBEE_VA_SHIM_H
#define PEEBEE_VA_SHIM_H
/* Loads libva.so.2, libva-drm.so.2, and libdrm.so.2 on demand via dlopen.
 * Never called in CPU-only mode. Returns 1 if loaded, 0 if unavailable. */
int peebee_va_load(void);
#endif
