#!/bin/sh
# Runs the end-to-end tests.
#   e2e/run.sh spec                      SPEC.md and the tests agree
#   e2e/run.sh ios [--device "iPhone 16"] [--only SubtitleTests] [--exclusive]   on a Mac after tools/setup.sh ios
#   e2e/run.sh peebee [ID ...]         our server
#   e2e/run.sh jellyfin                  real Jellyfin, only for tests that changed since it passed them
#   e2e/run.sh jellyfin ID ...|--all|--list    these, all of them, or just say which changed
#   e2e/run.sh wide [ID ...]             slow and rough: nightly, or when asked for
#   e2e/run.sh web|native [ID ...]       a client (TARGET=jellyfin to use real Jellyfin as its server, BROWSER=firefox)
#   e2e/run.sh player [ID ...]           our own player's pictures, read from the screen (clients/film/build.sh)
#   e2e/run.sh source [ID ...]           our own player's way to the film's bytes, on a bad line (clients/film/build.sh)
#   e2e/run.sh sound [ID ...]            the sound of our own Linux player, recorded
#   e2e/run.sh chip [ID ...]             the check of the graphics chip, with a false driver (clients/film/chip/build.sh --false)
#   e2e/run.sh move                      use real Jellyfin, stop it, and start ours in its place
#   e2e/run.sh swap                      both web clients, signed in through the move and back
#   e2e/run.sh side                      both on one computer, and every app with either
#   e2e/run.sh compare [--for SECONDS] [--seed N] [--rude]   random questions to both servers, answers compared
#   e2e/run.sh compare --changes [--for SECONDS] [--seed N]   the same random changes to both, and then what they know
#   e2e/run.sh libraries names|watch [--for SECONDS] [--seed N]   random libraries, against Jellyfin or a fresh scan
#   e2e/run.sh libraries strange [--for SECONDS] [--seed N]   letters of every kind, and bytes that are none, in names
#   e2e/run.sh network [--for SECONDS] [--seed N] [--behind nginx|caddy]   odd and broken requests, whole and in pieces
#   e2e/run.sh same OLD [NEW] [--for SECONDS] [--seed N] [--but WORDS] [--on] [--as NAME]   whether two builds of the server answer alike, byte for byte
#   e2e/run.sh same-app OLD [NEW] [--rounds N]   whether two builds of the Linux app ask the same
#   e2e/run.sh calls [--for SECONDS] [--seed N]   every call with odd values
#   e2e/run.sh days [--for SECONDS] [--seed N]   several users doing anything in any order, with crashes in between
#   e2e/run.sh files [--for SECONDS] [--seed N] [FILE ...]   odd and damaged films, read by us and by ffprobe
#   e2e/run.sh answers [--for SECONDS] [--seed N] [--round N] [--honest | --servers]   our apps, and a server that answers oddly, or only slowly, or several servers
#   e2e/run.sh film [--for SECONDS] [--seed N]   the Linux player's core: random jumps, late blocks, helpers that die
#   e2e/run.sh zoo [--seed N] [--keep] [film ...]   every picture and 200 jumps against FFmpeg
#   e2e/run.sh faults [--for SECONDS] [--seed N] [--verbose]   a disk that is full, broken or read-only, while people use it
#   e2e/run.sh line web|native [--for SECONDS] [--seed N] [--only KIND]   the real apps, on a line that cuts and lies
#   e2e/run.sh hasty [--for SECONDS] [--seed N] [--visits N] [--line]   impatient hands on our own Linux player, films that carry their numbers
#   e2e/run.sh shows [--for SECONDS] [--seed N] [--line]   the same with shows: the next episode, leaving, going on, and what Home says
#   e2e/run.sh lists [--for SECONDS] [--seed N] [--films N]   a long library in a hurry: to the end, sorted, filtered, into a film and back, with late answers
#   e2e/run.sh close [--for SECONDS] [--seed N] [--hands N] [--overtaking | --far]   the Linux app closed at any moment: gone at once, the place kept
#   e2e/run.sh rates [--for SECONDS] [--seed N] [--viewers N] [--plain]   converted films whose quality changes from piece to piece
#   e2e/run.sh ticket [--for SECONDS] [--seed N] [--late]   the ticket for a socket of our own protocol, against a model
#   e2e/run.sh back [--for SECONDS] [--seed N]   the server goes away and comes back while somebody looks around in the Linux app
#   e2e/run.sh crowd [--for SECONDS] [--seed N] [--people N] [--steady] [--verbose]   many people at the same moment
#   e2e/run.sh tonight [DAY]            the fuzzer whose turn it is, from fuzz/nightly, for 10 minutes
#   e2e/run.sh loans                     check shared film blocks across jumps in the Linux player model
#   e2e/run.sh play [--order ordered|seek|random] [NAME ...]   films of every kind, played as several devices
#   e2e/run.sh perf                      the saved measurements against their targets
# An ID is an area (AUTH) or one behaviour (AUTH-3). e2e/jellyfin-passed records what Jellyfin passed.
set -u
cd "$(dirname "$0")" || exit
what="${1:-}"; [ $# -gt 0 ] && shift
pattern=''
for id in "$@"; do case "$id" in --*) continue ;; *-*) one="$id" ;; *) one="$id-[0-9]+" ;; esac; pattern="${pattern:+$pattern|}$one"; done
run() { # FILE
  if [ -n "$pattern" ]; then node --test --test-reporter=spec --test-name-pattern="\\b($pattern)\\b" "$1"; else node --test --test-reporter=spec "$1"; fi
}
case "$what" in
  ios) exec node ios.mjs --local "$@" ;;
  spec) node check-spec.mjs && ../tools/version.sh >/dev/null ;;
  compare) node fuzz/compare.mjs "$@" ;;
  line) node fuzz/line.mjs "$@" ;;
  answers) node fuzz/answers.mjs "$@" ;;
  zoo) node fuzz/zoo.mjs "$@" ;;
  lists) node fuzz/lists.mjs "$@" ;;
  film)
    status=0
    node fuzz/film.mjs "$@" || status=1
    # The stand-in alone also runs on machines without the decoder.
    if [ "${PEEBEE_DECODER+x}" = x ] || [ "${PEEBEE_FILM+x}" = x ] || [ -x ../build/peebee-client ]; then
      node fuzz/zoo.mjs --quick || status=1
    fi
    exit "$status" ;;
  same-app) FROM="$OLDPWD" node fuzz/same-app.mjs "$@" ;;
  same) FROM="$OLDPWD" TARGET=peebee node fuzz/same.mjs "$@" ;;
  ticket) node fuzz/ticket.mjs "$@" ;;
  back) node fuzz/back.mjs "$@" ;;
  calls) TARGET=peebee node fuzz/calls.mjs "$@" ;;
  days) TARGET=peebee node fuzz/days.mjs "$@" ;;
  network) TARGET=peebee node fuzz/network.mjs "$@" ;;
  libraries) node fuzz/library.mjs "$@" ;;
  faults) TARGET=peebee node fuzz/faults.mjs "$@" ;;
  files) FROM="$OLDPWD" node fuzz/files.mjs "$@" ;;
  tonight)
    # Days since 1970, so that a month's end changes nothing.
    day="${1:-$(($(date +%s) / 86400))}"
    turns=$(grep -c '^[a-z]' fuzz/nightly); turn=$(grep '^[a-z]' fuzz/nightly | sed -n "$((day % turns + 1))p")
    echo "Tonight: e2e/run.sh $turn --for ${SECONDS_EACH:-600} --seed $day"
    # shellcheck disable=SC2086
    exec ./run.sh $turn --for "${SECONDS_EACH:-600}" --seed "$day" ;;
  crowd) TARGET=peebee node fuzz/crowd.mjs "$@" ;;
  loans) node fuzz/loans.mjs ;;
  hasty) node fuzz/hasty.mjs "$@" ;;
  shows) node fuzz/shows.mjs "$@" ;;
  close) node fuzz/close.mjs "$@" ;;
  rates) node fuzz/rates.mjs "$@" ;;
  play) TARGET=peebee node fuzz/play.mjs "$@" ;;
  perf) node ../perf/check.mjs ;;
  sound) run sound.test.mjs ;;
  player) E2E_FIXTURES=0 TARGET=peebee CLIENT=native run player.test.mjs ;;
  move) TARGET=jellyfin node move.mjs ;;
  swap) TARGET=jellyfin CLIENT=web node swap.mjs ;;
  leave) TARGET=jellyfin node leave.mjs "$@" ;;
  side) TARGET=jellyfin node side.mjs ;;
  peebee) TARGET=peebee run server.test.mjs ;;
  wide) TARGET=peebee CLIENT=native run wide.test.mjs ;;
  source) E2E_FIXTURES=0 run source.test.mjs ;;
  chip) TARGET=peebee CLIENT=native run chip.test.mjs ;;
  jellyfin)
    case "${1:-}" in --*) exec node jellyfin.mjs "$1" ;; esac
    if [ -n "$pattern" ]; then TARGET=jellyfin run server.test.mjs; else exec node jellyfin.mjs; fi ;;
  web | native) TARGET="${TARGET:-peebee}" CLIENT="$what" run client.test.mjs ;;
  # What is written at the top.
  *) awk 'NR > 1 { if (!/^#/) exit; sub(/^# ?/, ""); print }' run.sh >&2; exit 2 ;;
esac
