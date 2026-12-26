#!/bin/sh
# Standalone trial only. Needs a C compiler, make, nasm, curl and xz.
# Run clients/film/build.sh to make build/peebee-film. No system FFmpeg needed.
set -eu
cd "$(dirname "$0")/../.."
tools=${PEEBEE_TOOLS:-"$HOME/.peebee"}
v=8.1.4
sha=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
mkdir -p "$tools/dl" build
tools=$(cd "$tools" && pwd)
archive="$tools/dl/ffmpeg-$v.tar.xz"
prefix="$tools/film-$v-1"
if [ ! -f "$prefix/lib/libavformat.a" ]; then
    work=$(mktemp -d "$tools/film.XXXXXXXX")
    trap 'rm -rf "$work"' EXIT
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
            --disable-everything --enable-demuxer=mov,matroska,mpegts,avi \
            --enable-parser=h264,mpeg4video,mpegvideo --enable-decoder=h264,mpeg4,mpeg2video
        make -j"${JOBS:-2}" install
    )
    mv -T "$work/install" "$prefix"
fi
cc -std=c11 -D_POSIX_C_SOURCE=200809L -Wall -Wextra -O2 -pthread -I"$prefix/include" \
    clients/film/helper.c "$prefix/lib/libavformat.a" "$prefix/lib/libavcodec.a" \
    "$prefix/lib/libavutil.a" -lm -latomic -o build/peebee-film
