#!/bin/sh
# Tries a pull request against its target (looked up with gh), a branch against main, or main with every suite.
#   tools/review.sh 12     or     tools/review.sh some-branch     or     tools/review.sh main
# Works in its own folder, so nothing here changes. It shows what to read, then builds and tests.
set -eu
what="${1:?usage: tools/review.sh PULL_REQUEST|BRANCH}"
root=$(cd "$(dirname "$0")/.." && pwd); tools="${PEEBEE_TOOLS:-$HOME/.peebee}"; dir="$tools/review"
# shellcheck disable=SC1091
. "$tools/env"
cd "$root"
case "$what" in
  *[!0-9]*) ref="refs/heads/$what"; base=main ;;
  *) ref="refs/pull/$what/head"; base=$(gh api "repos/wkrettek/peebee/pulls/$what" --jq .base.ref) ;;
esac
git check-ref-format "refs/heads/$base"
git fetch -q origin "+refs/heads/$base:refs/remotes/origin/$base" "+$ref:refs/review/$what"
head=$(git rev-parse "refs/review/$what")
onto=$(git rev-parse "refs/remotes/origin/$base")
changes="$onto...$head"
git worktree remove --force "$dir" 2>/dev/null || true
git worktree add -q --detach "$dir" "$onto"
cd "$dir"
echo "== changes against $base"
git diff --stat "$changes"
echo "== read these closely: they decide what counts as passing, or run on other machines"
git diff --name-only "$changes" | grep -E '^(SPEC\.md|AGENTS\.md|ARCHITECTURE\.md|e2e/|perf/(targets|check|bench|floor|results)|tools/|\.github/|build\.sh)' || echo '(none)'
git -c user.name=review -c user.email=review@localhost merge -q --no-edit "$head" || { echo "review: conflicts with $base"; exit 1; }
[ ! -d "$root/clients/pkg" ] || [ ! -d clients ] || cp -al "$root/clients/pkg" clients/pkg
bad=0
step() { echo "== $*"; "$@" > "$tools/review.log" 2>&1 || { bad=1; echo FAILED; tail -40 "$tools/review.log"; return; }; grep -E '^ℹ (tests|pass|fail)|behaviours|not good' "$tools/review.log" || echo ok; }
step e2e/run.sh spec
# Has real Jellyfin passed these tests?
step e2e/run.sh jellyfin --list
[ -x build.sh ] && step ./build.sh
# GitHub only did these when the pull request was opened.
for one in check lint 'test --all-reaching'; do
  # shellcheck disable=SC2086
  step blood $one
done
# Everything has to pass. A behaviour that lost its test fails the spec check above.
suite() {
  echo "== e2e/run.sh $1"
  e2e/run.sh "$1" > "$tools/review.log" 2>&1 || { bad=1; echo FAILED; grep -E '^ *✖|Error:|screen:' "$tools/review.log" | sort -u | head -20; }
  grep -E '^ℹ (tests|pass|fail)' "$tools/review.log" || bad=1
}
[ -x build/peebee ] && suite peebee
if [ "$what" = main ] || git diff --name-only "$changes" | grep -qE '^(clients/|e2e/client)'; then
  # Our own Linux player. Its helper takes minutes to build, so it is kept until something in its folder changes.
  helper="$tools/helper-$(git rev-parse --short=16 HEAD:clients/film)"
  [ -x "$helper" ] || { step clients/film/build.sh; cp build/peebee-film "$helper" || bad=1; }
  [ ! -x "$helper" ] || cp "$helper" build/peebee-film
  step e2e/run.sh loans
  step e2e/run.sh film --for 60
  suite source
  suite sound
  suite player
  [ ! -d build/web ] || suite web
  [ ! -x build/peebee-native ] || suite native
fi
echo "== $([ $bad = 0 ] && echo 'all passed' || echo 'NOT READY')"
# Merges only the commit that was tested here. If someone has pushed since, GitHub refuses.
case "$what" in *[!0-9]*) ;; *) [ $bad = 1 ] || echo "gh api -X PUT repos/wkrettek/peebee/pulls/$what/merge -f merge_method=merge -f sha=$head" ;; esac
exit $bad
