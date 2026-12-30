#!/bin/sh
# Package the Apple Silicon app and the server with its web client.
set -eu
cd "$(dirname "$0")/.."
version=$(tools/version.sh)
server="peebee-$version-macos-arm64"
app="peebee-app-$version-macos-arm64"
./build.sh
BLOOD_CC="$(brew --prefix llvm@22)/bin/clang" BLOOD_WASM_LD="$(brew --prefix lld@22)/bin/wasm-ld" clients/build.sh web
cd build
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/$server" "$work/$app" "$work/test"
cp -R peebee web ../LICENSE ../VERSION "$work/$server/"
cp -R Peebee.app "$work/$app/"
for name in "$server" "$app"; do
  cp ../packaging/mac.md "$work/$name/README.md"
  COPYFILE_DISABLE=1 tar czf "$name.tar.gz" -C "$work" "$name"
  shasum -a 256 "$name.tar.gz" > "$name.tar.gz.sha256"
  tar xzf "$name.tar.gz" -C "$work/test"
done
cd "$work/test"
codesign --verify --deep --strict "$app/Peebee.app"
test -x "$app/Peebee.app/Contents/MacOS/peebee-film"
test "$("$server/peebee" --version)" = "peebee $version"
"$server/peebee" --data ./data --web "$server/web" --port 18096 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" || true; rm -rf "$work"' EXIT
for file in index.html surface.wasm; do
  curl -fsS --retry 5 --retry-connrefused "http://127.0.0.1:18096/web/$file" -o "$file"
  cmp "$file" "$server/web/$file"
done
