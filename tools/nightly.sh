#!/bin/sh
# Brings out what is on main as a pre-release, for whoever wants the newest and tells us what is wrong with it.
#   tools/nightly.sh        after tools/review.sh main has passed. Builds here, so it costs none of GitHub's minutes
set -eu
cd "$(dirname "$0")/.."
. "${PEEBEE_TOOLS:-$HOME/.peebee}/env"
git fetch -q --tags origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && git diff --quiet || { echo 'nightly: only from main as it is on GitHub'; exit 1; }
version=$(tools/version.sh); day=$(date -u +%Y%m%d); n=1
while git rev-parse -q --verify "refs/tags/v$version-nightly.$day.$n" >/dev/null; do n=$((n + 1)); done
tag="v$version-nightly.$day.$n"; last=$(git describe --tags --abbrev=0 --match 'v*' 2>/dev/null || true)
rm -f build/peebee-*.tar.gz build/peebee-*.tar.gz.sha256
tools/archive.sh && tools/archive-app.sh && tools/try-install.sh debian12 && tools/try-app.sh debian13
sed "s/VERSION/$version/g" packaging/nightly-notes.md >build/notes.md
if [ -n "$last" ]; then echo '## What is new'; git log --merges --first-parent --format='%b' "$last..HEAD" | sed -n 's/^\(..*\)/- \1/p'; fi >>build/notes.md
gh release create "$tag" --repo "$(git remote get-url origin | sed 's#.*[:/]\([^/]*/[^/]*\)$#\1#; s#\.git$##')" --prerelease --target "$(git rev-parse HEAD)" --title "Peebee $version nightly $day.$n" --notes-file build/notes.md build/peebee-*.tar.gz build/peebee-*.tar.gz.sha256
