#!/bin/sh
# Builds the clients into ../build: clients/build.sh [web] [native] [mac] [ios | ios-sim]
set -eu
cd "$(dirname "$0")"
[ -f pkg/.commit ] || { echo 'clients: run tools/setup.sh clients first' >&2; exit 1; }
decoder='' web=''
if [ "$(uname)" = Darwin ]; then
  [ $# -gt 0 ] || set -- mac
elif [ $# -eq 0 ]; then
  set -- web native
  # Overlap independent work in CI, keeping Blood's writes to the client workspace serial.
  if [ "${GITHUB_ACTIONS:-}" = true ] && [ -d native ]; then
    (cd .. && clients/film/build.sh) &
    decoder=$!
    trap 'wait' EXIT
  fi
fi
film/patch.sh
blood pkg fetch
# CI checks iOS alongside the app tests.
if [ "${PEEBEE_CI:-}" != build ]; then blood check ios; fi
out="$(cd .. && pwd)/build"
finish_web() {
  # Browsers that take gzip get these, a third of the size.
  gzip -9kn "$out/web.new/surface.wasm" "$out/web.new"/*.js "$out/web.new/ui.wgsl"
  # The app itself accounts for most of the first visit. Compress it once, at build time.
  node -e 'const fs = require("node:fs"), app = process.argv[1]
    fs.writeFileSync(app + ".br", require("node:zlib").brotliCompressSync(fs.readFileSync(app)))' "$out/web.new/surface.wasm"
  rm -rf "$out/web"; mv "$out/web.new" "$out/web"
}
for what in "$@"; do
  case "$what" in
    web)
      rm -rf "$out/web.new"; mkdir -p "$out/web.new/js"
      # Small comes first here: it has to be loaded and compiled before anything shows (PERF-11).
      blood build peebee.web --emit cdylib --opt z --target wasm32-unknown-unknown -o "$out/web.new/surface.wasm"
      # One script until playback. HLS and the Firefox worker load only when needed.
      node web/adapt-ui.mjs pkg/ui/web/js "$out/web.new/js"
      cp web/peebee.js web/player.js web/rate.js web/finger.js "$out/web.new/js/"
      esbuild "$out/web.new/js/peebee.js" --bundle --format=esm --minify --external:./hls.js --outfile="$out/web.new/peebee.js"
      rm -r "$out/web.new/js"
      cp pkg/ui/linux/shaders.wgsl.inc "$out/web.new/ui.wgsl"
      cp web/index.html web/stopped.js web/hls/* icon/favicon.svg icon/favicon.png icon/apple-touch-icon.png font/figtree.woff2 "$out/web.new/"
      cp pkg/LICENSE "$out/web.new/LICENSE-blood-ui.txt"; cp font/OFL.txt "$out/web.new/LICENSE-figtree.txt"
      if [ -n "$decoder" ]; then
        finish_web &
        web=$!
      else
        finish_web
      fi ;;
    native|mac)
      if [ "$what" = mac ] && [ "$(uname -sm)" != "Darwin arm64" ]; then
        echo 'clients: mac needs an Apple Silicon Mac' >&2; exit 2
      fi
      [ -d native ] || continue
      # Build the sandboxed decoder first so peebee-client embeds it in a single binary.
      if [ -n "$decoder" ]; then wait "$decoder"; else (cd .. && clients/film/build.sh); fi
      if [ "$(uname)" = Darwin ]; then
        MACOSX_DEPLOYMENT_TARGET=15.0 blood build peebee.native.main -o "$out/peebee-native"
        mac/bundle.sh "$out"
        continue
      fi
      blood build peebee.native.main -o "$out/peebee-client"
      # Verify Blood did not serve a stale cached object for the embedded decoder.
      node -e '
        const fs = require("node:fs");
        const bin = fs.readFileSync(process.argv[1]), elf = fs.readFileSync(process.argv[2]);
        if (!elf.length || !bin.includes(elf)) throw Error("embedded decoder bytes do not match .decoder.elf (stale cache)");
      ' "$out/peebee-client" native/.decoder.elf
      # Only for the tests: the app's sound without the app.
      blood build peebee.sound.main -o "$out/peebee-sound"
      # A Linux window has no icon of its own. The desktop finds it through these.
      rm -rf "$out/share"; mkdir -p "$out/share/applications" "$out/share/icons/hicolor/scalable/apps"
      cp native/peebee.desktop "$out/share/applications/"
      cp icon/peebee.svg "$out/share/icons/hicolor/scalable/apps/"
      # The app's letters. It finds them here, beside itself or one folder up.
      mkdir -p "$out/share/peebee/font"; cp font/*.ttf font/fonts.conf font/OFL.txt "$out/share/peebee/font/" ;;
    # Needs a Mac with Xcode and XcodeGen. Then open ios/Peebee.xcodeproj to run it.
    ios|ios-sim)
      for one in iphoneos:ios-arm64 iphonesimulator:ios-sim-arm64; do
        if [ "$what" = ios-sim ] && [ "${one%:*}" = iphoneos ]; then continue; fi
        lib="ios/lib/${one%:*}"
        mkdir -p "$lib/new"
        blood build peebee.ios --emit staticlib --target "${one#*:}" --emit-header "$lib/new/BloodApp.h" -o "$lib/new/libpeebee.a"
        # Keep the bridging header's timestamp when its contents haven't changed.
        install -C -m 644 "$lib/new/BloodApp.h" "$lib/new/libpeebee.a" "$lib/"
      done
      (cd ios && xcodegen generate) ;;
    *) echo "clients: unknown part $what" >&2; exit 2 ;;
  esac
done
if [ -n "$web" ]; then wait "$web"; fi
