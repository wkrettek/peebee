/* Embeds the stripped pure-C sandboxed decoder ELF into peebee-client's .rodata.
 * Built by clients/film/build.sh before blood build peebee.native.main.
 * Including .decoder_hash.h ensures Blood's build cache invalidates whenever .decoder.elf changes. */
#if defined(__linux__)
#include ".decoder_hash.h"

const char peebee_decoder_sha256[] = PEEBEE_DECODER_SHA256;

__asm__(
    ".section .rodata\n"
    ".balign 16\n"
    ".globl peebee_decoder_start\n"
    "peebee_decoder_start:\n"
    ".incbin \".decoder.elf\"\n"
    ".globl peebee_decoder_end\n"
    "peebee_decoder_end:\n"
    ".previous\n"
);
#endif
