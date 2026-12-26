#!/bin/sh
# Packs the check of the graphics chip for somebody's computer: build/peebee-chip-check.tar.gz
set -eu
cd "$(dirname "$0")/.."
clients/film/chip/build.sh
to=$(mktemp -d)/peebee-chip-check
mkdir -p "$to/films"
cp build/peebee-chip clients/film/chip/check.sh "$to/"; strip "$to/peebee-chip"
cp build/chip/*.mp4 build/chip/*.mkv build/chip/films.txt "$to/films/"
chmod 755 "$to/check.sh" "$to/peebee-chip"
tar -C "$to/.." --owner=0 --group=0 -czf build/peebee-chip-check.tar.gz peebee-chip-check
ls -l build/peebee-chip-check.tar.gz
