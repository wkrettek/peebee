#include "shim.h"

void (*peebee_opened)(uint64_t);
void (*peebee_stepped)(uint32_t);

uint64_t peebee_ios_open(const void *bytes, uint64_t size) {
    uint64_t handle = blood_ios_open(bytes, size);
    if (handle && peebee_opened) peebee_opened(handle);
    return handle;
}

uint32_t peebee_ios_event(uint64_t handle, uint32_t kind, uint32_t mods, int32_t a, int32_t b, uint64_t now, bool reduced, const void *text, uint64_t size) {
    uint32_t wants = blood_ios_event(handle, kind, mods, a, b, now, reduced, text, size);
    if (peebee_stepped) peebee_stepped(kind);
    return wants;
}
