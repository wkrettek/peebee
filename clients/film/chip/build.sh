#!/bin/sh
# Builds test fixtures for graphics-chip checks: build/chip/films.txt + six short films.
#   --false   also build/false_drv_video.so, for trying hardware decode where there is no chip
set -eu
cd "$(dirname "$0")/../../.."
mkdir -p build
[ "${1:-}" != --false ] || cc -std=gnu11 -Wall -Wextra -Wno-parentheses -Wno-cast-function-type -O2 -pthread -fPIC -shared clients/film/chip/false.c -o build/false_drv_video.so
[ -f build/chip/films.txt ] || node clients/film/chip/films.mjs build/chip
