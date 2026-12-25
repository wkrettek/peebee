#!/bin/sh
# Tries the container image as docs/container.md says: set up, play, restart, stop, a folder it can't write to, and moving
# in from a real Jellyfin if the reference is there. Builds it first. Needs docker, ffmpeg, the films from
# tools/setup.sh, and port 8096.
set -eu
cd "$(dirname "$0")/.."
[ -n "${MEDIA:-}" ] || { echo 'try-image: run . ~/.peebee/env first' >&2; exit 1; }
. packaging/play.sh
tools/image.sh >/dev/null; image="peebee:$(cat VERSION)" box=''
[ "$(code "$at/System/Ping" || true)" = 000 ] || fail 'something is on port 8096 already'
trap '[ -z "$box" ] || docker stop "$box" >/dev/null' EXIT
# With as few rights as it needs. Its data is in a volume without a name, which goes with it.
start() { box="$(docker run -d --rm --network host --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -v "$MEDIA:/srv/films:ro" "$@")"; up; }
up() { n=0; until [ "$(code "$at/System/Ping" || true)" = 200 ]; do n=$((n + 1)); [ $n -lt 60 ] || fail "does not start: $(docker logs "$box" 2>&1)"; sleep 0.5; done; }
[ "$(docker run --rm "$image" --version)" = "peebee $(cat VERSION)" ] || fail 'another version'

start "$image"; play; [ "$(docker exec "$box" id -u)" = 1000 ] || fail 'runs as somebody else'
docker restart "$box" >/dev/null; up; [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail 'signed out by a restart'
# It hears that it should stop, and isn't killed after ten seconds.
was="$(date +%s)"; docker stop "$box" >/dev/null; box=''; [ $(($(date +%s) - was)) -lt 5 ] || fail 'had to be killed'
echo '  set up, played, converted, restarted and stopped'

shut="$(mktemp -d)"; if docker run --rm --user 1234 -v "$shut:/data" "$image" >"$shut/said" 2>&1; then fail 'started without its data'; fi
grep -q 'could not start: .*/data' "$shut/said" || fail "a closed folder: $(cat "$shut/said")"; echo '  says that it may not write'

if [ -n "${JELLYFIN:-}" ]; then
  old="$(mktemp -d)"; token="$(e2e/run.sh leave "$old/jellyfin" | tail -1)"; chmod -R a+rX "$old"
  start -v "$old/jellyfin:/jellyfin:ro" "$image" --jellyfin /jellyfin --folder "$MEDIA=/srv/films"
  docker logs "$box" 2>&1 | grep 'moved in from Jellyfin: 2 users, 2 libraries' || fail "$(docker logs "$box" 2>&1)"; [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail "Jellyfin's sign-in does not work"
  n=0; until curl -sf "$at/Items?recursive=true&includeItemTypes=Movie&isPlayed=true&ApiKey=$token" | grep -q '"Name":"Red Tide'; do n=$((n + 1)); [ $n -lt 40 ] || fail 'what was watched is not there'; sleep 0.5; done
  echo '  moved in from a real Jellyfin'
fi
echo "✔ $image"
