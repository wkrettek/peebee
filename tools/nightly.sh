#!/bin/sh
# Brings out what is on main as a pre-release, for whoever wants the newest and tells us what is wrong with it.
#   tools/nightly.sh build      the archives, tried on clean systems, and the notes. Needs Docker
#   tools/nightly.sh publish    puts them on GitHub. .github/workflows/nightly.yml does both every night
set -eu
cd "$(dirname "$0")/.."
version=$(tools/version.sh)
case "${1:-}" in
build)
  rm -f build/peebee-*.tar.gz build/peebee-*.tar.gz.sha256
  # One to a line: in a chain with &&, sh goes on after a failure that isn't the last.
  tools/archive.sh
  tools/archive-app.sh
  tools/try-install.sh debian12
  tools/try-app.sh debian13
  last=$(git describe --tags --abbrev=0 --match 'v*' 2>/dev/null || true)
  sed "s/VERSION/$version/g" packaging/nightly-notes.md >build/notes.md
  echo "Built from $(git rev-parse --short=12 HEAD)." >>build/notes.md
  if [ -n "$last" ]; then
    printf '\n## What is new\n\n' >>build/notes.md
    git log --merges --first-parent --format=%b "$last..HEAD" | sed -n 's/^\(..*\)/- \1/p' >>build/notes.md
  fi ;;
publish)
  day=$(date -u +%Y%m%d) n=1
  while git rev-parse -q --verify "refs/tags/v$version-nightly.$day.$n" >/dev/null; do n=$((n + 1)); done
  gh release create "v$version-nightly.$day.$n" --prerelease --target "$(git rev-parse HEAD)" --title "Peebee $version nightly $day.$n" \
    --notes-file build/notes.md build/peebee-*.tar.gz build/peebee-*.tar.gz.sha256 ;;
*) sed -n '2,4s/^# *//p' "$0"; exit 2 ;;
esac
