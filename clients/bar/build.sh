#!/bin/sh
# The bar for our own player (#349), only for measuring: the newest mpv as a library, with the FFmpeg and dav1d of
# clients/film/build.sh. It never ships, and has no sound. Needs what that script needs, libass-dev, git, and python3 with jinja2.
set -eu
cd "$(dirname "$0")/../.."
root=$PWD
clients/film/build.sh
tools=$(cd "${PEEBEE_TOOLS:-$HOME/.peebee}" && pwd)
v=$(sed -n 's/^v=//p' clients/film/build.sh)
plain=$(ls -d "$tools/film-$v-$(uname -m)-$(sha256sum clients/film/build.sh | cut -c1-16)")
prefix="$tools/bar-$(cat clients/film/build.sh clients/bar/build.sh clients/bar/planes.patch | sha256sum | cut -c1-16)"
if [ ! -d "$prefix" ]; then
    work=$(mktemp -d "$tools/bar.XXXXXXXX"); to="$work/to";
    export PKG_CONFIG_PATH="$to/lib/pkgconfig:$plain/lib/pkgconfig"
    tar -xf "$tools/dl/ffmpeg-$v.tar.xz" -C "$work"
    (cd "$work/ffmpeg-$v"
     ./configure --prefix="$to" --disable-programs --disable-doc --disable-debug --enable-pic --disable-avdevice --disable-autodetect \
         --enable-libdav1d --extra-cflags="-I$plain/include" --extra-ldflags="-L$plain/lib" --disable-everything \
         --enable-demuxer=mov,matroska,mpegts,avi --enable-parser=h264,hevc,av1,aac,mpeg4video,mpegvideo --enable-decoder=h264,hevc,libdav1d,aac,mpeg4,mpeg2video \
         --enable-protocol=http,tcp,file --enable-filter=abuffer,abuffersink,aformat,anull,buffer,buffersink,null,format,scale,bwdif
     make -j"${JOBS:-2}" install)
    git clone -q --depth 1 --recurse-submodules --shallow-submodules -b v7.387.0 https://github.com/haasn/libplacebo "$work/placebo"
    meson setup "$work/p" "$work/placebo" --prefix="$to" --libdir=lib --buildtype=release -Dvulkan=disabled -Dopengl=disabled -Dd3d11=disabled -Dshaderc=disabled -Dglslang=disabled -Dlcms=disabled -Ddemos=false -Dtests=false -Ddefault_library=static
    ninja -C "$work/p" install
    git clone -q --depth 1 -b v0.42.0 https://github.com/mpv-player/mpv "$work/mpv"
    patch -d "$work/mpv" -p1 < "$root/clients/bar/planes.patch"
    meson setup "$work/m" "$work/mpv" --prefix="$to" --libdir=lib --buildtype=release --auto-features=disabled -Dc_link_args="-L$plain/lib -lstdc++" -Dgl=disabled -Dlibmpv=true -Dcplayer=false -Ddefault_library=shared
    ninja -C "$work/m" install
    find "$to" -name '*.pc' -exec sed -i "s|$to|$prefix|g" {} +
    mv -T "$to" "$prefix"
    rm -rf "$work"
fi
echo "$prefix"
