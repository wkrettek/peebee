// Conversions between 32-bit and 16-bit floats, which `ui` uses for colours. Compilers call these by
// name when the processor has no instruction for it. Clang 23 no longer needs them for WebAssembly,
// but the versions in Ubuntu 24.04 do, and don't supply them.
#include <stdint.h>

// Weak, because Blood 0.0.22 links a package's `common` C files twice for WebAssembly.
#define SHARED __attribute__((weak))

typedef union { float f; uint32_t u; } bits;

SHARED float __extendhfsf2(uint16_t h) {
  uint32_t sign = (uint32_t)(h & 0x8000) << 16, e = (h >> 10) & 31, m = h & 1023;
  bits b;
  if (e == 31) b.u = sign | 0x7f800000u | m << 13;            // infinity and NaN
  else if (e) b.u = sign | (e + 112) << 23 | m << 13;         // ordinary numbers
  else { b.f = (float)m * 0x1p-24f; b.u |= sign; }            // zero and the smallest ones, exactly
  return b.f;
}

// Rounds to the nearest, and to even when halfway, as the hardware does.
SHARED uint16_t __truncsfhf2(float f) {
  bits b = {.f = f};
  uint32_t sign = b.u >> 16 & 0x8000, a = b.u & 0x7fffffff;
  if (a > 0x7f800000u) return sign | 0x7e00 | (a >> 13 & 0x3ff);
  if (a >= 0x477ff000u) return sign | 0x7c00;                 // too large, once rounded
  if (a < 0x38800000u) {                                      // below the smallest ordinary number
    if (a < 0x33000000u) return sign;
    uint32_t shift = 126 - (a >> 23), m = (a & 0x7fffff) | 0x800000, half = 1u << (shift - 1), rest = m & ((half << 1) - 1);
    m >>= shift;
    return sign | (m + (rest > half || (rest == half && (m & 1))));
  }
  uint32_t r = (a - 0x38000000u) >> 13, rest = a & 0x1fff;
  return sign | (r + (rest > 0x1000 || (rest == 0x1000 && (r & 1))));
}
