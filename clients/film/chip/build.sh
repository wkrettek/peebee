#!/bin/sh
# Builds what tries out the graphics chip: build/peebee-chip and its films in build/chip.
# Needs a C compiler, make, nasm, curl, xz, node, the ffmpeg program with x264, x265, libvpx and SVT-AV1 for the films,
# and libva-dev (libva 2, which every system with VA-API has).
set -eu
cd "$(dirname "$0")/../../.."
tools=${PEEBEE_TOOLS:-"$HOME/.peebee"}
# The same version as in ../build.sh.
v=8.1.4
sha=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
mkdir -p "$tools/dl" build
tools=$(cd "$tools" && pwd)
archive="$tools/dl/ffmpeg-$v.tar.xz"
prefix="$tools/film-chip-$v-1"
if [ ! -f "$prefix/lib/libavformat.a" ]; then
    work=$(mktemp -d "$tools/film.XXXXXXXX")
    if [ ! -f "$archive" ]; then
        curl -fsSL --retry 3 "https://ffmpeg.org/releases/ffmpeg-$v.tar.xz" -o "$work/archive"
        mv "$work/archive" "$archive"
    fi
    echo "$sha  $archive" | sha256sum -c -
    tar -xf "$archive" -C "$work"
    (
        cd "$work/ffmpeg-$v"
        ./configure --prefix="$work/install" --disable-autodetect --disable-network \
            --disable-programs --disable-doc --disable-debug --disable-shared --enable-static \
            --disable-avdevice --disable-avfilter --disable-swscale --disable-swresample \
            --disable-everything --enable-demuxer=mov,matroska --enable-parser=h264,hevc,vp9,av1 \
            --enable-decoder=h264,hevc,vp9,av1 --enable-libdrm --enable-vaapi \
            --enable-hwaccel=h264_vaapi,hevc_vaapi,vp9_vaapi,av1_vaapi
        make -j"${JOBS:-2}" install
    )
    mv -T "$work/install" "$prefix"
fi
cc -std=gnu11 -Wall -Wextra -O2 -pthread -I"$prefix/include" clients/film/chip/check.c \
    "$prefix/lib/libavformat.a" "$prefix/lib/libavcodec.a" "$prefix/lib/libavutil.a" \
    -lva -lva-drm -ldrm -lm -latomic -o build/peebee-chip
# For trying the check where there is no chip.
[ "${1:-}" != --false ] || cc -std=gnu11 -Wall -Wextra -Wno-parentheses -Wno-cast-function-type -O2 -fPIC -shared clients/film/chip/false.c -o build/false_drv_video.so
[ -f build/chip/films.txt ] || node clients/film/chip/films.mjs build/chip
