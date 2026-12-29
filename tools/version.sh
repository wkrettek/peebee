#!/bin/sh
# Makes this version NEW everywhere: tools/version.sh 0.2.0. Without NEW, only says whether all places agree.
set -eu
cd "$(dirname "$0")/.."
places='server/package.blood clients/native/package.blood clients/ios/package.blood clients/ios/project.yml server/main.blood clients/native/main.blood clients/web/peebee.js'
# The guides name the archives and the image: peebee-0.1.0-linux, peebee-app-0.1.0-linux and peebee:0.1.0.
guides='docs/installing.md docs/container.md docs/desktop-app.md'
now="$(cat VERSION)"
esc() { printf '%s\n' "$1" | sed 's/\./\\./g'; }
# How it is written there: `version: "0.1.0"`, `VERSION: str = "0.1.0"`, `version: '0.1.0'` or `MARKETING_VERSION: 0.1.0`.
at() { printf '([vV][eE][rR][sS][iI][oO][nN](: str = |: )["'\'']?)%s([^0-9.]|$)' "$(esc "$1")"; }
if [ "$#" -gt 1 ]; then
  echo 'usage: tools/version.sh [NEW]' >&2
  exit 2
fi
if [ "$#" = 1 ]; then
  printf '%s\n' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo 'version: give three numbers, like 0.2.0' >&2; exit 1; }
  now_re="$(esc "$now")"
  for f in $places; do
    sed -E "s/$(at "$now")/\\1$1\\3/" "$f" >"$f.version.tmp" && mv "$f.version.tmp" "$f"
  done
  for f in $guides; do
    sed -E "s/(peebee-|peebee-app-|peebee:)$now_re([^0-9.]|\$)/\\1$1\\2/g" "$f" >"$f.version.tmp" && mv "$f.version.tmp" "$f"
  done
  printf '%s\n' "$1" >VERSION; now="$1"
fi
now_re="$(esc "$now")"
for f in $places; do grep -Eq "$(at "$now")" "$f" || { echo "version: $f doesn't say $now" >&2; exit 1; }; done
for f in $guides; do
  grep -Eq "(peebee-|peebee-app-|peebee:)$now_re([^0-9.]|\$)" "$f" || { echo "version: $f doesn't name $now" >&2; exit 1; }
  ! grep -Eo '(peebee-|peebee-app-|peebee:)[0-9]+\.[0-9]+\.[0-9]+' "$f" | grep -Ev "(peebee-|peebee-app-|peebee:)$now_re\$" >/dev/null || { echo "version: $f names another version than $now" >&2; exit 1; }
done
echo "$now"
