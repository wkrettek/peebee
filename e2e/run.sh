#!/bin/sh
# Runs the end-to-end tests: e2e/run.sh spec | jellyfin | bloodfin | web | native | all
set -u
cd "$(dirname "$0")"
one() {
  echo "== $1"
  case "$1" in
    spec) node check-spec.mjs ;;
    jellyfin | bloodfin) TARGET="$1" node --test --test-reporter=spec server.test.mjs ;;
    web | native) TARGET=bloodfin CLIENT="$1" node --test --test-reporter=spec client.test.mjs ;;
    *) echo "usage: $0 spec|jellyfin|bloodfin|web|native|all" >&2; return 2 ;;
  esac
}
if [ "${1:-}" != all ]; then one "${1:-}"; exit; fi
bad=0
for t in spec jellyfin bloodfin web native; do one "$t" || bad=1; done
exit $bad
