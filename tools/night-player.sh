#!/bin/sh
# Run the headless part of the player's night after setting up the clients, or with `window` the part that needs a
# display (Xvfb), a sound server (pulseaudio) and build/peebee-native.
set -eu
cd "$(dirname "$0")/.."

seed=${SEED:-$(date +%s)}
seconds=${NIGHT_FILM_SECONDS:-900}
case "$seed" in ''|*[!0-9]*) echo 'SEED must be an unsigned integer' >&2; exit 2 ;; esac
case "$seconds" in ''|*[!0-9]*|0?*) echo 'NIGHT_FILM_SECONDS must be a decimal number of seconds' >&2; exit 2 ;; esac
part=${1:-headless}
case "$part" in headless|window) ;; *) echo 'usage: tools/night-player.sh [window]' >&2; exit 2 ;; esac
[ -x build/peebee-film ] || { echo 'Run clients/film/build.sh first' >&2; exit 2; }

exec 9>build/night-player.lock
flock -n 9 || { echo 'The player night is already running in this checkout' >&2; exit 2; }

# Take the first two CPUs already available to this process, including in a cpuset.
affinity=$(taskset -pc "$$")
cpus=$(printf '%s\n' "${affinity##*: }" | awk -F, '{
    for (i = 1; i <= NF && count < 2; i++) {
        n = split($i, range, "-")
        last = n == 2 ? range[2] : range[1]
        for (cpu = range[1] + 0; cpu <= last && count < 2; cpu++) {
            printf "%s%d", count ? "," : "", cpu
            count++
        }
    }
}')
taskset -pc "$cpus" "$$" >/dev/null

logs=$(mktemp -d "${TMPDIR:-/tmp}/peebee-night-player.XXXXXXXX")
commit=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
printf 'Player night (%s): %s at %s, commit %s, CPUs %s\n' "$part" "$(hostname)" "$(date -Is)" "$commit" "$cpus"
printf 'Seed %s, film budget %s seconds\nLogs: %s\n' "$seed" "$seconds" "$logs"

failed=0
run() {
    name=$1; limit=$2; shift 2
    if timeout --kill-after=15s "$limit" "$@" >"$logs/$name.log" 2>&1; then
        printf '%s: clean\n' "$name"
    else
        status=$?
        printf '%s: failed (%s), see %s/%s.log\n' "$name" "$status" "$logs" "$name"
        failed=1
    fi
}

if [ "$part" = window ]; then
    hands=${NIGHT_HANDS_SECONDS:-600}
    run hasty "$((hands + 120))" e2e/run.sh hasty --for "$hands" --seed "$seed"
    run visits 1800 e2e/run.sh hasty --visits "${NIGHT_VISITS:-500}" --seed "$seed"
    for n in 1 2 3; do run "player-$n" 300 e2e/run.sh player; done
    run sound 600 e2e/run.sh sound
    run keys 300 env CLIENT=native e2e/run.sh wide HARD-34943
else
    run film "$((seconds + 600))" e2e/run.sh film --for "$seconds" --seed "$seed"
    run zoo 600 e2e/run.sh zoo --seed "$seed"
    run loans 600 e2e/run.sh loans
    run source 600 env SEED="$seed" PEEBEE_FILM="$PWD/build/peebee-film" e2e/run.sh source
fi
if [ "$failed" -eq 0 ]; then echo clean; else echo 'not clean'; fi
exit "$failed"
