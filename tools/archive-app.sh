#!/bin/sh
# Builds the archive with the desktop app for Linux: build/peebee-app-VERSION-linux-x86-64.tar.gz, and its checksum.
# It runs on systems as new as the one it is built on, so build it on Ubuntu 24.04. Needs tools/setup.sh clients.
set -eu
cd "$(dirname "$0")/.."
name="peebee-app-$(tools/version.sh)-linux-x86-64" out="$PWD/build"
clients/build.sh native; clients/film/chip/build.sh
to="$out/$name"; rm -rf "$to"; mkdir -p "$to/bin" "$to/lib/peebee" "$to/share"
cp "$out/peebee-native" "$out/peebee-film" "$out/peebee-film-chip" "$to/bin/"; cp -R "$out/share/." "$to/share/"
# No system has this library, so it comes along, and the app looks for it beside itself.
cp /usr/local/lib/libwgpu_native.so "$to/lib/peebee/"
patchelf --set-rpath '$ORIGIN/../lib/peebee' "$to/bin/peebee-native"
mkdir -p "$to/share/doc/peebee"; cp LICENSE packaging/LICENSE-wgpu-native.txt "$to/share/doc/peebee/"; cp clients/pkg/LICENSE "$to/share/doc/peebee/LICENSE-blood-ui.txt"
# Which FFmpeg and dav1d are in peebee-film, how they were built, and their licences.
mkdir "$to/share/doc/peebee/film"; cp "$out/film-notices/"* "$to/share/doc/peebee/film/"; cp clients/film/chip/build.sh "$to/share/doc/peebee/film/build-chip.sh"
# For somebody who wants to know what their graphics chip gets right. It isn't installed.
mkdir -p "$to/graphics-check/films"; cp clients/film/chip/check.sh "$out/peebee-chip" "$to/graphics-check/"; strip "$to/graphics-check/peebee-chip"; chmod 755 "$to/graphics-check/check.sh"
cp "$out/chip/"*.mp4 "$out/chip/"*.mkv "$out/chip/films.txt" "$to/graphics-check/films/"
cp docs/desktop-app.md "$to/README.md"
when="$(git log -1 --format=%ct)"
tar -C "$out" --sort=name --owner=0 --group=0 --numeric-owner --mtime="@$when" -cf - "$name" | gzip -9n >"$out/$name.tar.gz"
(cd "$out" && sha256sum "$name.tar.gz" | tee "$name.tar.gz.sha256")
