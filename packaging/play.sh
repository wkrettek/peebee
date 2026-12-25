# Shared by packaging/try.sh and tools/try-image.sh: sets a new server up at $at, and plays a film from /srv/films.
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
