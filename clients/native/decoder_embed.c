/* Embeds the stripped pure-C sandboxed decoder ELF into peebee-client's .rodata.
 * Built by clients/film/build.sh before blood build peebee.native.main. */
#if defined(__linux__)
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
