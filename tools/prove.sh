#!/bin/sh
# tools/prove.sh BRANCH ID...   Run the branch's server tests against local main and the branch.
# Example: tools/prove.sh HEAD SETUP-1 AUTH-3
# Exit 0 if all proven, 1 if not proven, 2 if a comparison couldn't run.
set -eu
usage() { sed -n '2,4s/^# //p' "$0"; }
if [ "${1:-}" = --help ]; then usage; exit 0; fi
if [ "$#" -lt 2 ]; then usage >&2; exit 2; fi
branch=$1; shift
for id do
  case "$id" in *[!A-Z0-9-]*) usage >&2; exit 2 ;; esac
  printf '%s\n' "$id" | grep -Eq '^[A-Z]+-[0-9]+$' || { usage >&2; exit 2; }
done
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
cache="${PEEBEE_TOOLS:-$HOME/.peebee}/prove"
failed() { echo "couldn't run: $*" >&2; exit 2; }
main=$(git rev-parse --verify 'refs/heads/main^{commit}') || failed 'no local main'
fix=$(git rev-parse --verify --end-of-options "$branch^{commit}") || failed "$branch"
mkdir -p "$cache" || failed "$cache"
cache=$(cd "$cache" && pwd)
tmp=$(mktemp -d "$cache/run.XXXXXXXX") || failed "$cache"
cleanup() {
  for tree in "$tmp/main" "$tmp/fix"; do
    [ ! -d "$tree" ] || git worktree remove --force "$tree" >&2 || rm -rf "$tree"
  done
  rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 2' HUP INT TERM
build() {
  git worktree add -q --detach "$tmp/$1" "$2" || failed "check out $2"
  (cd "$tmp/$1" && ./build.sh && test -x build/peebee) >&2 || failed "build $2"
}
before="$cache/$main"
if [ ! -x "$before" ]; then
  build main "$main"
  mv "$tmp/main/build/peebee" "$before" || failed "save build of main"
fi
build fix "$fix"
echo "main $(git rev-parse --short "$main") -> $branch $(git rev-parse --short "$fix")"
(cd "$tmp/fix/e2e" && TARGET=peebee node "$root/tools/prove.mjs" "$before" "$tmp/fix/build/peebee" "$@")
