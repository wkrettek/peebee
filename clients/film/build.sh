#!/bin/sh
# Builds the unified sandboxed media decoder (CPU + on-demand VA-API via dlopen)
# into clients/native/.decoder.elf for embedding in peebee-client.
# Needs a C compiler, make, nasm, curl, xz, pkg-config, meson, ninja, libva-dev, and libdrm-dev.
# Pass --ubsan to build an unstripped UBSan standalone decoder at build/peebee-decoder-ubsan.
set -eu
cd "$(dirname "$0")/../.."
case "$#:${1:-}" in
    0:) output=clients/native/.decoder.elf; strip_out=1; set -- -O2 ;;
    1:--ubsan)
        output=build/peebee-decoder-ubsan
        strip_out=0
        set -- -O1 -g -fno-omit-frame-pointer -fsanitize=undefined -fno-sanitize-recover=all
        ;;
    *) echo 'usage: clients/film/build.sh [--ubsan]' >&2; exit 2 ;;
esac
tools=${PEEBEE_TOOLS:-"$HOME/.peebee"}
v=8.1.4
sha=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
dav=1.5.5
dav_sha=ca96b1d0ba3f01f55de7231d775892b64994ba061aaeeaaa4f662a390b3abf9e
mkdir -p "$tools/dl" build
tools=$(cd "$tools" && pwd)
work=$(mktemp -d "$tools/film.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
jobs=${JOBS:-2}

# Check cached sources too. Never cache a partial or unverified download.
source_tar() {
    name=${1##*/}
    file="$tools/dl/$name"
    if [ ! -f "$file" ]; then
        file="$work/$name"
        curl -fsSL --retry 3 "$1" -o "$file"
    fi
    echo "$2  $file" | sha256sum -c -
    if [ "$file" = "$work/$name" ]; then mv "$file" "$tools/dl/$name"; fi
    printf '%s  %s\n' "$2" "$1" >> "$work/sources"
}
source_tar "https://ffmpeg.org/releases/ffmpeg-$v.tar.xz" "$sha"
source_tar "https://download.videolan.org/pub/videolan/dav1d/$dav/dav1d-$dav.tar.xz" "$dav_sha"

# Every sound that FFmpeg knows by itself, or an old camera's film would play in silence. They are small. FFmpeg lists
# these two among the pictures.
sounds() { sed -n '/^\/\* audio codecs/,/^\/\* subtitles/s/^extern const FFCodec ff_\(.*\)_decoder;.*/\1/p' libavcodec/allcodecs.c | paste -sd, -; }

# A new configuration must not pick up an older library.
recipe=$(sha256sum clients/film/build.sh | cut -c1-16)
prefix="$tools/film-$v-$(uname -m)-$recipe"
if [ ! -d "$prefix" ]; then
    tar -xf "$tools/dl/ffmpeg-$v.tar.xz" -C "$work"
    tar -xf "$tools/dl/dav1d-$dav.tar.xz" -C "$work"
    dest="$work/install"
    meson setup "$work/dav" "$work/dav1d-$dav" --prefix=/ --libdir=lib \
        --default-library=static --buildtype=release -Denable_tools=false \
        -Denable_tests=false -Denable_examples=false -Denable_docs=false
    DESTDIR="$dest" ninja -C "$work/dav" -j "$jobs" install
    (
        cd "$work/ffmpeg-$v"
        PKG_CONFIG_PATH="$dest/lib/pkgconfig" ./configure --prefix=/ --disable-autodetect --disable-network --disable-protocols \
            --disable-programs --disable-doc --disable-debug --disable-shared --enable-static \
            --disable-avdevice --disable-avfilter --disable-swscale \
            --extra-cflags="-I$dest/include" --extra-ldflags="-L$dest/lib" \
            --disable-everything --enable-demuxer=mov,matroska,mpegts,avi,aac,loas,ac3,eac3,dts,mp3,flac \
            --enable-parser=vp8,vp9,h264,hevc,av1,aac,mpeg4video,mpegvideo --enable-libdav1d --enable-bsf=extract_extradata \
            --enable-parser=aac_latm,ac3,dca,flac,mlp,mpegaudio,opus,vorbis \
            --enable-decoder="$(sounds),speex,s302m" --enable-decoder=vp8,vp9,h264,hevc,libdav1d,av1,mpeg4,mpeg2video \
            --enable-libdrm --enable-vaapi \
            --enable-hwaccel=h264_vaapi,hevc_vaapi,vp9_vaapi,av1_vaapi,mpeg2_vaapi
        make -j"$jobs" DESTDIR="$dest" install
    )
    mkdir -p "$dest/notices"
    cp "$work/ffmpeg-$v/COPYING.LGPLv2.1" "$dest/notices/FFmpeg.txt"
    cp "$work/dav1d-$dav/COPYING" "$dest/notices/dav1d.txt"
    cp "$work/sources" clients/film/build.sh "$dest/notices/"
    mv -T "$dest" "$prefix"
fi

va_cflags=$(pkg-config --cflags libva libva-drm libdrm)
cc -std=c11 -D_POSIX_C_SOURCE=200809L -Wall -Wextra "$@" -pthread -I"$prefix/include" -c clients/film/helper.c -o "$work/helper.o"
# shellcheck disable=SC2086
cc -std=gnu11 -Wall -Wextra "$@" $va_cflags -c clients/film/va_shim.c -o "$work/va_shim.o"
# shellcheck disable=SC2086
cc -std=gnu11 -DCHECK_CHIP_EMBEDDED -Wall -Wextra "$@" -pthread -I"$prefix/include" $va_cflags -c clients/film/chip/check.c -o "$work/check.o"
cc -pthread "$@" "$work/helper.o" "$work/va_shim.o" "$work/check.o" \
    "$prefix/lib/libavformat.a" "$prefix/lib/libavcodec.a" \
    "$prefix/lib/libswresample.a" "$prefix/lib/libavutil.a" "$prefix/lib/libdav1d.a" \
    -lm -latomic -o "$work/decoder"
if ldd "$work/decoder" 2>&1 | grep -Eq 'libva|libdrm'; then
    echo "decoder unexpectedly links libva or libdrm:" >&2
    ldd "$work/decoder" >&2
    exit 1
fi
[ "$strip_out" = 0 ] || strip "$work/decoder"
mv -f "$work/decoder" "$output"
if [ "$output" = clients/native/.decoder.elf ]; then
    hash=$(sha256sum "$output" | cut -d" " -f1)
    printf '#define PEEBEE_DECODER_SHA256 "%s"\n' "$hash" > clients/native/.decoder_hash.h
fi
mkdir -p build/film-notices
cp "$prefix/notices/"* build/film-notices/
