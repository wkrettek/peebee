#!/bin/sh
# Generates the small media library every E2E test uses. Nothing here is copyrighted.
set -eu
out="${1:?usage: fixtures.sh DIR}"
[ -f "$out/.done-v2" ] && exit 0
mkdir -p "$out"
clip() { # path seconds colour tone
  mkdir -p "$(dirname "$1")"
  ffmpeg -nostdin -v error -y \
    -f lavfi -i "color=c=$3:s=320x180:r=24:d=$2" -f lavfi -i "sine=frequency=$4:duration=$2" \
    -map 0:v -map 1:a -c:v libx264 -preset ultrafast -g 24 -pix_fmt yuv420p -c:a aac -b:a 64k \
    -movflags +faststart "$1"
}
m="$out/movies"; s="$out/shows"
clip "$m/Red Tide (2019)/Red Tide (2019).mp4" 20 red 440
clip "$m/Blue Reef (2021)/Blue Reef (2021).mp4" 12 blue 550
clip "$m/A Green Sea (2005)/A Green Sea (2005).mp4" 8 green 660
clip "$s/Fin Tales (2020)/Season 01/Fin Tales S01E01.mp4" 8 yellow 300
clip "$s/Fin Tales (2020)/Season 01/Fin Tales S01E02.mp4" 8 orange 320
clip "$s/Fin Tales (2020)/Season 02/Fin Tales S02E01.mp4" 8 purple 340
# Over five minutes, because Jellyfin keeps no resume point for anything shorter.
clip "$m/Long Drift (2010)/Long Drift (2010).mp4" 400 navy 220
# HEVC in Matroska with an embedded subtitle: forces the transcoding path in browsers.
d="$m/Deep Trench (2023)"; mkdir -p "$d"
printf '1\n00:00:01,000 --> 00:00:03,000\nHello from the trench\n\n2\n00:00:05,000 --> 00:00:07,000\nStill going down\n' > "$out/t.srt"
ffmpeg -nostdin -v error -y -f lavfi -i "color=c=magenta:s=320x180:r=24:d=14" -f lavfi -i "sine=frequency=700:duration=14" -i "$out/t.srt" \
  -map 0:v -map 1:a -map 2:s -c:v libx265 -preset ultrafast -x265-params log-level=error:keyint=24 -pix_fmt yuv420p \
  -c:a ac3 -c:s srt -metadata:s:s:0 language=eng "$d/Deep Trench (2023).mkv"
rm "$out/t.srt"
ffmpeg -nostdin -v error -y -f lavfi -i "color=c=red:s=200x300" -frames:v 1 "$m/Red Tide (2019)/poster.jpg"
touch "$out/.done-v2"
