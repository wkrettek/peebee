#!/bin/sh
# Runs the end-to-end tests.
#   e2e/run.sh spec                      SPEC.md and the tests agree
#   e2e/run.sh peebee [ID ...]         our server
#   e2e/run.sh jellyfin [ID ...]         real Jellyfin, the reference
#   e2e/run.sh web|native [ID ...]       a client (TARGET=jellyfin to use real Jellyfin as its server)
#   e2e/run.sh perf                      the saved measurements against their targets
# An ID is an area (AUTH) or one behaviour (AUTH-3). A full jellyfin run that already passed is not
# repeated until the tests change; set AGAIN=1 to force it.
set -u
cd "$(dirname "$0")" || exit
what="${1:-}"; [ $# -gt 0 ] && shift
pattern=''
for id in "$@"; do case "$id" in *-*) one="$id" ;; *) one="$id-[0-9]+" ;; esac; pattern="${pattern:+$pattern|}$one"; done
run() { # FILE
  if [ -n "$pattern" ]; then node --test --test-reporter=spec --test-name-pattern="\\b($pattern)\\b" "$1"; else node --test --test-reporter=spec "$1"; fi
}
case "$what" in
  spec) node check-spec.mjs ;;
  perf) node ../perf/check.mjs ;;
  peebee) TARGET=peebee run server.test.mjs ;;
  jellyfin)
    stamp="${PEEBEE_TOOLS:-$HOME/.peebee}/jellyfin-passed"
    now=$(cat server.test.mjs lib.mjs server.mjs fixtures.sh | sha256sum)
    if [ -z "$pattern" ] && [ -z "${AGAIN:-}" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$now" ]; then
      echo 'Already passed on Jellyfin with these tests. AGAIN=1 runs it anyway.'; exit 0
    fi
    TARGET=jellyfin run server.test.mjs || exit
    if [ -z "$pattern" ]; then mkdir -p "$(dirname "$stamp")"; echo "$now" > "$stamp"; fi ;;
  web | native) TARGET="${TARGET:-peebee}" CLIENT="$what" run client.test.mjs ;;
  *) sed -n '2,11s/^# \{0,1\}//p' run.sh >&2; exit 2 ;;
esac
