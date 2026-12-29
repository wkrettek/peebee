#!/bin/sh
# Run from clients/ after building the desktop app and decoder.
set -eu
out=$1
work=$(mktemp -d "$out/mac.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
app="$work/Peebee.app"
bin="$app/Contents/MacOS"
res="$app/Contents/Resources"
icons="$work/Peebee.iconset"
mkdir -p "$bin" "$res" "$icons"
cp "$out/peebee-native" "$bin/Peebee"
cp "$out/peebee-film" "$bin/"
cp -R "$out/film-notices" "$res/"
cp ../LICENSE "$res/LICENSE.txt"
cp pkg/LICENSE "$res/LICENSE-blood-ui.txt"
clang -std=c23 -fobjc-arc -framework AppKit mac/icon.m -o "$work/icon"
"$work/icon" > "$work/Peebee.png"
for size in 16 32 128 256 512; do
    file="$icons/icon_${size}x$size"
    sips -z "$size" "$size" "$work/Peebee.png" --out "$file.png" >/dev/null
    sips -z "$((size*2))" "$((size*2))" "$work/Peebee.png" --out "$file@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$res/Peebee.icns"
sed "s/@VERSION@/$(cat ../VERSION)/g" mac/Info.plist > "$app/Contents/Info.plist"
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$bin/peebee-film"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
rm -rf "$out/Peebee.app"
mv "$app" "$out/"
