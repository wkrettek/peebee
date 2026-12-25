#!/bin/sh
# Makes this version NEW everywhere: tools/version.sh 0.2.0. Without NEW, only says whether all places agree.
set -eu
cd "$(dirname "$0")/.."
places='server/package.blood clients/native/package.blood clients/ios/package.blood clients/ios/project.yml server/main.blood clients/native/main.blood clients/web/peebee.js'
# The guides name the archives and the image: peebee-0.1.0-linux, peebee-app-0.1.0-linux and peebee:0.1.0.
guides='docs/installing.md docs/container.md docs/desktop-app.md'
now="$(cat VERSION)"
# How it is written there: `version: "0.1.0"`, `VERSION: str = "0.1.0"`, `version: '0.1.0'` or `MARKETING_VERSION: 0.1.0`.
at() { echo "\\([vV][eE][rR][sS][iI][oO][nN]\\(: str = \\|: \\)[\"']\\{0,1\\}\\)$(echo "$1" | sed 's/\./\\./g')"; }
if [ $# = 1 ]; then
  echo "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo 'version: give three numbers, like 0.2.0' >&2; exit 1; }
  for f in $places; do sed -i "s/$(at "$now")/\\1$1/" "$f"; done
  for f in $guides; do sed -i "s/\(peebee-\|peebee-app-\|peebee:\)$(echo "$now" | sed 's/\./\\./g')/\1$1/g" "$f"; done
  echo "$1" >VERSION; now="$1"
fi
for f in $places; do grep -q "$(at "$now")" "$f" || { echo "version: $f doesn't say $now" >&2; exit 1; }; done
for f in $guides; do ! grep -Eo '(peebee-|peebee-app-|peebee:)[0-9]+\.[0-9]+\.[0-9]+' "$f" | grep -Fv -- "$now" || { echo "version: $f names another version than $now" >&2; exit 1; }; done
echo "$now"
