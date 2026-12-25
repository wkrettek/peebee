#!/bin/sh
# Runs inside a clean system: see tools/try-install.sh.
set -eu
at=http://localhost:8096 auth='Authorization: MediaBrowser Client="try", Device="try", DeviceId="try", Version="1"'
fail() { echo "  $*" >&2; exit 1; }
json() { sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p"; }
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
# Sets it up, and plays a film as it is and converted.
play() {
  curl -sf -X POST -H 'Content-Type: application/json' -d '{"Name":"fin","Password":"reef"}' $at/Startup/User; curl -sf -X POST $at/Startup/Complete
  in="$(curl -sf -X POST -H "$auth" -H 'Content-Type: application/json' -d '{"Username":"fin","Pw":"reef"}' $at/Users/AuthenticateByName)"; token="$(echo "$in" | json AccessToken)"; [ -n "$token" ] || fail "no sign-in: $in"
  [ "$(code $at/web/)" = 200 ] || fail 'no web client'
  curl -sf -X POST "$at/Library/VirtualFolders?name=Films&collectionType=movies&paths=/srv/films/movies&refreshLibrary=true&ApiKey=$token" -H 'Content-Type: application/json' -d '{}'
  films() { curl -sf "$at/Items?recursive=true&includeItemTypes=Movie&searchTerm=Red%20Tide&ApiKey=$token"; }
  n=0; until films | grep -q '"TotalRecordCount":1'; do n=$((n + 1)); [ $n -lt 40 ] || fail "no films: $(films)"; sleep 0.5; done
  film="$(films | sed 's/"SeriesId":"[^"]*"//g; s/.*"Name":"Red Tide[^{]*"Id":"\([0-9a-f]*\)".*/\1/')"
  [ "$(code "$at/Videos/$film/stream?static=true&ApiKey=$token")" = 200 ] || fail 'the film does not play'
  # With ffmpeg, inside all the walls around the service. Fedora's own can't make H.264, and then the installer says so.
  if ! ffmpeg -hide_banner -encoders 2>/dev/null | grep -q ' libx264 '; then echo '  (this ffmpeg makes no H.264, so converting is not tried)'; return; fi
  info="$(curl -sf -X POST "$at/Items/$film/PlaybackInfo?ApiKey=$token" -H 'Content-Type: application/json' -d '{"EnableDirectPlay":false,"EnableDirectStream":false,"AllowVideoStreamCopy":false,"DeviceProfile":{"TranscodingProfiles":[{"Type":"Video","Container":"ts","Protocol":"hls","VideoCodec":"h264","AudioCodec":"aac"}]}}')"
  url="$(echo "$info" | json TranscodingUrl | sed 's/\\u0026/\&/g')"; [ -n "$url" ] || fail "nothing to convert: $info"
  base="$at${url%/*}"; list="$(curl -sf "$at$url" | grep -v '^#' | head -1)"; case "$list" in /*) list="$at$list" ;; *) list="$base/$list" ;; esac
  piece="$(curl -sf "$list" | grep -v '^#' | head -1)"; case "$piece" in /*) piece="$at$piece" ;; *) piece="${list%/*}/$piece" ;; esac
  [ "$(curl -s -o /tmp/piece -w '%{http_code}' "$piece")" = 200 ] && ffprobe -v error -show_entries stream=codec_name -of csv=p=0 /tmp/piece | grep -q h264 || fail 'converting does not work'
}
cd /root && tar xzf peebee.tar.gz && cd peebee-*/

if [ ! -d /run/systemd/system ]; then
  # Only the program can be tried here, by hand, and that the installer says why.
  ./install.sh 2>&1 | grep -q "doesn't use systemd" || fail 'does not say that systemd is missing'
  mkdir -m 700 /tmp/data; ./peebee --data /tmp/data --web web 2>/tmp/log & n=0
  until [ "$(code $at/System/Ping)" = 200 ]; do n=$((n + 1)); [ $n -lt 40 ] || fail "does not start: $(cat /tmp/log)"; sleep 0.5; done
  play; echo '  (without systemd: only the program)'; exit 0
fi


# Refused, and nothing is touched.
./install.sh --nonsense 2>/dev/null && fail 'took an unknown option'
ff="$(command -v ffmpeg)"; mv "$ff" "$ff.away"; if ./install.sh >/tmp/said 2>&1; then fail 'installed without ffmpeg'; fi; mv "$ff.away" "$ff"
grep -q 'ffmpeg is missing' /tmp/said || fail "without ffmpeg it says: $(cat /tmp/said)"
[ ! -e /opt/peebee ] && [ ! -e /etc/peebee.conf ] || fail 'left something behind'

./install.sh | tee /tmp/said; grep -q "^peebee: installed peebee .*" /tmp/said || fail 'did not say that it is installed'
[ "$(stat -c '%U %a' /var/lib/peebee)" = 'peebee 700' ] || fail "the data folder: $(stat -c '%U %a' /var/lib/peebee)"
[ "$(ps -o user= -p "$(systemctl show -p MainPID --value peebee)" 2>/dev/null || echo peebee)" = peebee ] || fail 'runs as somebody else'
[ "$(code http://"$(hostname -i | cut -d' ' -f1)":8096/System/Ping || true)" = 000 ] || fail 'others can reach it without --public'

play

# An update keeps everything, also what someone wrote in the options.
echo 'PEEBEE_OPTIONS=--public --port 8096' >/etc/peebee.conf
./install.sh | tee /tmp/said; grep -q '^peebee: updated from' /tmp/said || fail 'did not update'
[ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail 'signed out by the update'
grep -q -- '--public --port 8096' /etc/peebee.conf || fail 'changed the options'
[ "$(code http://"$(hostname -i | cut -d' ' -f1)":8096/System/Ping)" = 200 ] || fail 'others cannot reach it with --public'

# A new one that doesn't start: the last that worked is still there, and the next try takes its place.
cp peebee good; printf '#!/bin/sh\n[ "$1" = --version ] && echo "peebee 9.9.9" && exit 0\necho broken >&2; exit 1\n' >peebee
./install.sh >/tmp/said 2>&1 && fail 'a broken program counts as installed'; grep -q "peebee 9.9.9 doesn't start. peebee .* is in /opt/peebee.old" /tmp/said || fail "a broken one: $(cat /tmp/said)"
/opt/peebee.old/peebee --version >/dev/null || fail 'the old one is gone'; mv good peebee; systemctl reset-failed peebee; ./install.sh >/dev/null; [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail 'not well again'; [ ! -e /opt/peebee.old ] || fail 'left the old one'

systemctl is-enabled --quiet peebee || fail 'does not start with the computer'
systemctl kill -s KILL peebee; sleep 7; [ "$(code $at/System/Ping)" = 200 ] || fail 'does not come back after a crash'
systemd-analyze security --no-pager peebee 2>/dev/null | tail -1
./install.sh --remove; [ ! -e /opt/peebee ] && [ -s /var/lib/peebee/peebee.db ] || fail 'removed too much or too little'
./install.sh >/dev/null; [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail 'the data did not come back'
