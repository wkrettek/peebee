#!/bin/sh
# Builds the clients into ../build: clients/build.sh [web] [native]    (both by default)
set -eu
cd "$(dirname "$0")"
[ -f pkg/.commit ] || { echo 'clients: run tools/setup.sh clients first' >&2; exit 1; }
[ $# -gt 0 ] || set -- web native
blood pkg fetch
out="$(cd .. && pwd)/build"
for what in "$@"; do
  case "$what" in
    web)
      rm -rf "$out/web.new"; mkdir -p "$out/web.new"
      blood build peebee.web --emit cdylib --target wasm32-unknown-unknown -o "$out/web.new/surface.wasm"
      node web/adapt-ui.mjs pkg/ui/web/js "$out/web.new"
      cp pkg/ui/linux/shaders.wgsl.inc "$out/web.new/ui.wgsl"
      cp web/index.html web/peebee.js web/player.js web/hls/* "$out/web.new/"
      cp pkg/LICENSE "$out/web.new/LICENSE-blood-ui.txt"
      # Browsers that take gzip get these, a third of the size.
      gzip -9kn "$out/web.new/surface.wasm" "$out/web.new"/*.js "$out/web.new/ui.wgsl"
      rm -rf "$out/web"; mv "$out/web.new" "$out/web" ;;
    native) if [ -d native ]; then blood build peebee.native.main -o "$out/peebee-native"; fi ;;
    *) echo "clients: unknown part $what" >&2; exit 2 ;;
  esac
done
