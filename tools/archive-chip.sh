#!/bin/sh
# Packs the check of the graphics chip for somebody's computer: build/peebee-chip-check.tar.gz
set -eu
cd "$(dirname "$0")/.."
clients/film/build.sh; clients/film/chip/build.sh
to=$(mktemp -d)/peebee-chip-check
mkdir -p "$to/bin" "$to/graphics-check/films"
cp clients/native/.decoder.elf "$to/bin/peebee-client"
cp clients/film/chip/check.sh "$to/graphics-check/"
cp build/chip/*.mp4 build/chip/*.mkv build/chip/films.txt "$to/graphics-check/films/"
chmod 755 "$to/graphics-check/check.sh" "$to/bin/peebee-client"
tar -C "$to/.." --owner=0 --group=0 -czf build/peebee-chip-check.tar.gz peebee-chip-check
ls -l build/peebee-chip-check.tar.gz
