#!/bin/sh
# Build the embedded Linux decoder with on-demand VA-API, or the Mac bundle’s CPU helper.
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
# FFmpeg splits pkg-config flags on spaces, including those in the dav1d path.
case "$tools" in
    *' '*) work=$(mktemp -d /tmp/peebee-film.XXXXXXXX) ;;
    *) work=$(mktemp -d "$tools/film.XXXXXXXX") ;;
esac
trap 'rm -rf "$work"' EXIT
jobs=${JOBS:-2}
if [ "$(uname)" = Darwin ]; then
    export MACOSX_DEPLOYMENT_TARGET=15.0
    set -- "$@" -D_DARWIN_C_SOURCE
    if [ "$strip_out" = 1 ]; then output=build/peebee-film; else output=build/peebee-film-ubsan; fi
    sha256sum() { shasum -a 256 "$@"; }
fi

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

# Nobody uses a film's fonts, and there can be 100 MB of them before the first picture.
no_fonts() { mkv=libavformat/matroskadec.c; line='{ MATROSKA_ID_ATTACHMENTS, EBML_LEVEL1,'; grep -q "$line" $mkv && sed "/$line/d" $mkv > $mkv.new && mv $mkv.new $mkv; }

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
        no_fonts
        export PKG_CONFIG_PATH="$dest/lib/pkgconfig"
        if [ "$(uname)" = Darwin ]; then
            export PKG_CONFIG_LIBDIR="$PKG_CONFIG_PATH" PKG_CONFIG_SYSROOT_DIR="$dest"
            set --
        else
            set -- --enable-decoder=av1 --enable-libdrm --enable-vaapi \
                --enable-hwaccel=h264_vaapi,hevc_vaapi,vp9_vaapi,av1_vaapi,mpeg2_vaapi
        fi
        ./configure --prefix=/ --disable-autodetect --disable-network --disable-protocols \
            --disable-programs --disable-doc --disable-debug --disable-shared --enable-static \
            --disable-avdevice --disable-avfilter --disable-swscale \
            --extra-cflags="-I$dest/include" --extra-ldflags="-L$dest/lib" \
            --disable-everything --enable-demuxer=mov,matroska,mpegts,avi,aac,loas,ac3,eac3,dts,mp3,flac \
            --enable-parser=vp8,vp9,h264,hevc,av1,aac,mpeg4video,mpegvideo --enable-libdav1d --enable-bsf=extract_extradata \
            --enable-parser=aac_latm,ac3,dca,flac,mlp,mpegaudio,opus,vorbis \
            --enable-decoder="$(sounds),speex,s302m" --enable-decoder=vp8,vp9,h264,hevc,libdav1d,mpeg4,mpeg2video "$@"
        make -j"$jobs" DESTDIR="$dest" install
    )
    mkdir -p "$dest/notices"
    cp "$work/ffmpeg-$v/COPYING.LGPLv2.1" "$dest/notices/FFmpeg.txt"
    cp "$work/dav1d-$dav/COPYING" "$dest/notices/dav1d.txt"
    cp "$work/sources" clients/film/build.sh "$dest/notices/"
    if [ "$(uname)" = Darwin ]; then mv "$dest" "$prefix"; else mv -T "$dest" "$prefix"; fi
fi
if [ "$(uname)" = Darwin ]; then
    cc -std=c11 -D_POSIX_C_SOURCE=200809L -Wall -Wextra "$@" -pthread -I"$prefix/include" \
        clients/film/helper.c "$prefix/lib/libavformat.a" "$prefix/lib/libavcodec.a" \
        "$prefix/lib/libswresample.a" "$prefix/lib/libavutil.a" "$prefix/lib/libdav1d.a" -lm -o "$output"
else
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
fi
mkdir -p build/film-notices
cp "$prefix/notices/"* build/film-notices/
