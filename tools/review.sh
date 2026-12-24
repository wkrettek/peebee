#!/bin/sh
# For the maintainer: tries a pull request, or a branch, as it would be after merging into main.
#   tools/review.sh 12 [APP-10 ...]     or     tools/review.sh some-branch
# Works in its own folder, so nothing here changes. It shows what to read, then builds and tests.
set -eu
what="${1:?usage: tools/review.sh PULL_REQUEST|BRANCH [CLIENT TEST ID ...]}"; shift
root=$(cd "$(dirname "$0")/.." && pwd); tools="${PEEBEE_TOOLS:-$HOME/.peebee}"; dir="$tools/review"
# shellcheck disable=SC1091
. "$tools/env"
cd "$root"
case "$what" in *[!0-9]*) ref="refs/heads/$what" ;; *) ref="refs/pull/$what/head" ;; esac
git fetch -q origin "+refs/heads/main:refs/remotes/origin/main" "+$ref:refs/review/$what"
git worktree remove --force "$dir" 2>/dev/null || true
git worktree add -q --detach "$dir" origin/main
cd "$dir"
echo "== changes"
git diff --stat "origin/main...refs/review/$what"
echo "== read these closely: they decide what counts as passing, or run on other machines"
git diff --name-only "origin/main...refs/review/$what" | grep -E '^(SPEC\.md|AGENTS\.md|ARCHITECTURE\.md|e2e/|perf/(targets|check|bench|floor|results)|tools/|\.github/|build\.sh)' || echo '(none)'
git -c user.name=review -c user.email=review@localhost merge -q --no-edit "refs/review/$what" || { echo 'review: conflicts with main'; exit 1; }
[ ! -d "$root/clients/pkg" ] || [ ! -d clients ] || cp -al "$root/clients/pkg" clients/pkg
bad=0
step() { echo "== $*"; "$@" > "$tools/review.log" 2>&1 || { bad=1; echo FAILED; tail -40 "$tools/review.log"; return; }; grep -E '^ℹ (tests|pass|fail)|behaviours|not good' "$tools/review.log" || echo ok; }
step e2e/run.sh spec
[ -x build.sh ] && step ./build.sh
# What nobody has written yet fails, so what counts is that nothing which passed on main stops passing.
suite() { # NAME [ID ...]
  name=$1; shift; new="$tools/passes-$name"; old="$tools/main-passes-$name"; touch "$old"
  echo "== e2e/run.sh $name $*"
  e2e/run.sh "$name" "$@" > "$tools/review.log" 2>&1 || true
  sed -n 's/^ *✔ \([A-Z]*-[0-9].*\) (.*/\1/p' "$tools/review.log" | sort -u > "$new"
  grep -E '^ℹ (tests|pass|fail)' "$tools/review.log" || bad=1
  lost=$(comm -23 "$old" "$new"); [ -z "$lost" ] || { bad=1; echo "STOPPED PASSING:"; echo "$lost"; }
  echo "newly passing:"; comm -13 "$old" "$new" | sed 's/^/  /'
}
[ -x build/peebee ] && suite peebee
# Our server can't answer all that the clients ask yet (issues 3, 4 and 7), so real Jellyfin stands in here.
export TARGET=jellyfin
# A client test for a missing screen waits 10 s for it, so only run what passed before and what you name.
if git diff --name-only "origin/main...refs/review/$what" | grep -qE '^clients/'; then
  for c in web native; do
    ids=$( (grep -oE '^APP-[0-9]+' "$tools/main-passes-$c" 2>/dev/null || true; [ $# -eq 0 ] || printf '%s\n' "$@") | sort -u)
    { [ "$c" = web ] && [ ! -d build/web ]; } || { [ "$c" = native ] && [ ! -x build/peebee-native ]; } || [ -z "$ids" ] && continue
    # shellcheck disable=SC2086
    suite "$c" $ids
  done
fi
echo "== $([ $bad = 0 ] && echo 'all passed' || echo 'NOT READY')"
# Merges only the commit that was tested here. If someone has pushed since, GitHub refuses.
case "$what" in *[!0-9]*) ;; *) [ $bad = 1 ] || echo "gh api -X PUT repos/wkrettek/peebee/pulls/$what/merge -f merge_method=squash -f sha=$(git rev-parse "refs/review/$what")" ;; esac
# After merging, make this the new standard:
#   for f in ~/.peebee/passes-*; do cp "$f" "$(dirname "$f")/main-$(basename "$f")"; done
exit $bad
