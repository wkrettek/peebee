#!/bin/sh
# Packs the check of the graphics chip for somebody's computer: build/peebee-chip-check.tar.gz
set -eu
cd "$(dirname "$0")/.."
clients/film/build.sh; clients/film/chip/build.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
to="$work/peebee-chip-check"
mkdir -p "$to/bin" "$to/graphics-check/films"
cp clients/native/.decoder.elf "$to/bin/peebee-client"
cp clients/film/chip/check.sh "$to/graphics-check/"
cp build/chip/*.mp4 build/chip/*.mkv build/chip/films.txt "$to/graphics-check/films/"
chmod 755 "$to/graphics-check/check.sh" "$to/bin/peebee-client"
tar -C "$work" --owner=0 --group=0 -czf build/peebee-chip-check.tar.gz.part peebee-chip-check
mv build/peebee-chip-check.tar.gz.part build/peebee-chip-check.tar.gz
ls -l build/peebee-chip-check.tar.gz
