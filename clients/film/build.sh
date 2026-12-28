#!/bin/sh
# Run clients/film/build.sh with a C compiler, make, nasm, curl, xz,
# pkg-config, meson and ninja. No system FFmpeg or dav1d needed.
# Pass --ubsan to build an instrumented helper beside the regular one.
set -eu
cd "$(dirname "$0")/../.."
case "$#:${1:-}" in
    0:) output=build/peebee-film; set -- -O2 ;;
    1:--ubsan)
        output=build/peebee-film-ubsan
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
atomic=-latomic
if [ "$(uname)" = Darwin ]; then
    export MACOSX_DEPLOYMENT_TARGET=15.0
    set -- "$@" -D_DARWIN_C_SOURCE
    atomic=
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
        export PKG_CONFIG_PATH= PKG_CONFIG_LIBDIR="$dest/lib/pkgconfig" PKG_CONFIG_SYSROOT_DIR="$dest"
        ./configure --prefix=/ --disable-autodetect --disable-network --disable-protocols \
            --disable-programs --disable-doc --disable-debug --disable-shared --enable-static \
            --disable-avdevice --disable-avfilter --disable-swscale \
            --disable-everything --enable-demuxer=mov,matroska,mpegts,avi,aac,loas,ac3,eac3,dts,mp3,flac \
            --enable-parser=vp8,vp9,h264,hevc,av1,aac,mpeg4video,mpegvideo --enable-libdav1d --enable-bsf=extract_extradata \
            --enable-parser=aac_latm,ac3,dca,flac,mlp,mpegaudio,opus,vorbis \
            --enable-decoder="$(sounds),speex,s302m" --enable-decoder=vp8,vp9,h264,hevc,libdav1d,mpeg4,mpeg2video
        make -j"$jobs" DESTDIR="$dest" install
    )
    mkdir -p "$dest/notices"
    cp "$work/ffmpeg-$v/COPYING.LGPLv2.1" "$dest/notices/FFmpeg.txt"
    cp "$work/dav1d-$dav/COPYING" "$dest/notices/dav1d.txt"
    cp "$work/sources" clients/film/build.sh "$dest/notices/"
    if [ "$(uname)" = Darwin ]; then mv "$dest" "$prefix"; else mv -T "$dest" "$prefix"; fi
fi
cc -std=c11 -D_POSIX_C_SOURCE=200809L -Wall -Wextra "$@" -pthread -I"$prefix/include" \
    clients/film/helper.c "$prefix/lib/libavformat.a" "$prefix/lib/libavcodec.a" \
    "$prefix/lib/libswresample.a" "$prefix/lib/libavutil.a" "$prefix/lib/libdav1d.a" -lm ${atomic:+"$atomic"} -o "$output"
mkdir -p build/film-notices
cp "$prefix/notices/"* build/film-notices/
