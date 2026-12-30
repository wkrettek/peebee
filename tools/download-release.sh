#!/bin/sh
# Promote only a successful main build of this exact commit.
set -eu
cd "$(dirname "$0")/.."
sha=$(git rev-parse HEAD)
run=$(gh run list --workflow release.yml --branch main --commit "$sha" --status success \
  --json databaseId,event --jq 'map(select(.event == "push" or .event == "workflow_dispatch"))[0].databaseId // empty')
[ -n "$run" ] || { echo "No successful release build on main for $sha" >&2; exit 1; }
version=$(tools/version.sh)
mkdir -p build
for platform in linux-x86-64 macos-arm64; do
  gh run download "$run" -n "$platform" -D build
  for name in "peebee-$version-$platform" "peebee-app-$version-$platform"; do
    (cd build && sha256sum -c "$name.tar.gz.sha256")
  done
done
