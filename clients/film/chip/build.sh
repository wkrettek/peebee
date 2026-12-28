#!/bin/sh
# Builds what uses the graphics chip: build/peebee-film-chip, the helper of ../build.sh with VA-API, and build/peebee-chip,
# which tries out what a chip can do, with its films in build/chip.
# Needs what ../build.sh needs, libva-dev and libdrm-dev (libva 2, which every system with VA-API has), node, and for the
# films the ffmpeg program with x264, x265, libvpx and SVT-AV1.
#   --false   also build/false_drv_video.so, for trying both where there is no chip
set -eu
cd "$(dirname "$0")/../../.."
clients/film/build.sh
tools=${PEEBEE_TOOLS:-"$HOME/.peebee"}
tools=$(cd "$tools" && pwd)
# The same sources, which that script has checked, and its dav1d.
v=$(sed -n 's/^v=//p' clients/film/build.sh)
plain="$tools/film-$v-$(uname -m)-$(sha256sum clients/film/build.sh | cut -c1-16)"
# What the plain helper can read and hear, this one can too.
eval "$(grep -E '^(sounds|no_fonts)\(\)' clients/film/build.sh)"
same=$(sed -n '/--disable-everything/,/[^\\]$/p' clients/film/build.sh | tr -d '\\\n')
prefix="$tools/film-chip-$v-$(uname -m)-$(cat clients/film/build.sh clients/film/chip/build.sh | sha256sum | cut -c1-16)"
if [ ! -d "$prefix" ]; then
    work=$(mktemp -d "$tools/film.XXXXXXXX")
    trap 'rm -rf "$work"' EXIT
    tar -xf "$tools/dl/ffmpeg-$v.tar.xz" -C "$work"
    (
        cd "$work/ffmpeg-$v"
        no_fonts
        eval "set -- $same"
        PKG_CONFIG_PATH="$plain/lib/pkgconfig" ./configure --prefix=/ --disable-autodetect --disable-network --disable-protocols \
            --disable-programs --disable-doc --disable-debug --disable-shared --enable-static \
            --disable-avdevice --disable-avfilter --disable-swscale \
            --extra-cflags="-I$plain/include" --extra-ldflags="-L$plain/lib" \
            "$@" --enable-parser=vp9 --enable-decoder=av1,vp9 --enable-libdrm --enable-vaapi \
            --enable-hwaccel=h264_vaapi,hevc_vaapi,vp9_vaapi,av1_vaapi,mpeg2_vaapi
        make -j"${JOBS:-2}" DESTDIR="$work/install" install
    )
    mv -T "$work/install" "$prefix"
fi
can() { nm "$1/lib/libavcodec.a" 2>/dev/null | sed -n 's/.* [DdRr] \(ff_.*_\(decoder\|parser\)\)$/\1/p' | sort -u; }
can "$plain" >build/plain.can; less=$(can "$prefix" | comm -13 - build/plain.can); rm build/plain.can
[ -z "$less" ] || { echo "the helper with the chip can't do what the plain one can: $less" >&2; exit 1; }
libs="$prefix/lib/libavformat.a $prefix/lib/libavcodec.a $prefix/lib/libswresample.a $prefix/lib/libavutil.a $plain/lib/libdav1d.a -lva -lva-drm -ldrm -lm -latomic"
# shellcheck disable=SC2086
cc -std=gnu11 -Wall -Wextra -O2 -pthread -I"$prefix/include" clients/film/chip/check.c $libs -o build/peebee-chip
# shellcheck disable=SC2086
cc -std=c11 -D_POSIX_C_SOURCE=200809L -DFILM_CHIP -Wall -Wextra -O2 -pthread -I"$prefix/include" clients/film/helper.c $libs -o build/peebee-film-chip
[ "${1:-}" != --false ] || cc -std=gnu11 -Wall -Wextra -Wno-parentheses -Wno-cast-function-type -O2 -fPIC -shared clients/film/chip/false.c -o build/false_drv_video.so
[ -f build/chip/films.txt ] || node clients/film/chip/films.mjs build/chip
