#!/bin/sh
# Plays films with build/peebee-app-*.tar.gz on clean systems that have only what docs/desktop-app.md asks for, and no
# ffmpeg. The app runs in a container's files. The screen, the sound server and the tests that look and listen are ours.
# Needs Docker, root, and what e2e/run.sh player needs.    tools/try-app.sh [debian13 ubuntu fedora arch]
set -eu
cd "$(dirname "$0")/.."
archive="$PWD/build/peebee-app-$(cat VERSION)-linux-x86-64.tar.gz"; [ -f "$archive" ] || tools/archive-app.sh
[ $# -gt 0 ] || set -- debian13 ubuntu fedora arch
bad=0 own=$(mktemp -d /tmp/try-app.XXXXXX) box=
trap '[ -z "$box" ] || docker rm -f "$box" >/dev/null; rm -rf "$own"' EXIT
tar xzf "$archive" -C "$own"; app=$(echo "$own"/peebee-app-*)
for what in "$@"; do
  apt='apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends mesa-vulkan-drivers libvulkan1 libwayland-client0 libxkbcommon0 libxcb-randr0 libharfbuzz0b libfontconfig1 libpulse0 fonts-dejavu-core >/dev/null'
  case "$what" in
    debian13) from=debian:13-slim how="$apt" ;; ubuntu) from=ubuntu:24.04 how="$apt" ;;
    fedora) from=fedora:43 how='dnf install -y -q mesa-vulkan-drivers vulkan-loader libwayland-client libxkbcommon libxcb harfbuzz fontconfig pulseaudio-libs dejavu-sans-fonts >/dev/null' ;;
    arch) from=archlinux:latest how='pacman -Syu --noconfirm --quiet vulkan-swrast vulkan-icd-loader wayland libxkbcommon libxcb harfbuzz fontconfig libpulse ttf-dejavu >/dev/null' ;;
    *) echo "try-app: what is $what?" >&2; exit 1 ;;
  esac
  if ! printf 'FROM %s\nRUN %s\n' "$from" "$how" | docker build -q --network host --build-arg HTTPS_PROXY --build-arg HTTP_PROXY -t "peebee-app-$what" - >/dev/null; then echo "✖ $what: no such system here"; bad=1; continue; fi
  box=$(docker run -d --network host --pid host -v /tmp:/tmp "peebee-app-$what" sleep 3600); pid=$(docker inspect -f '{{.State.Pid}}' "$box")
  if docker exec "$box" sh -c "command -v ffmpeg || ldd $app/bin/peebee-native $app/bin/peebee-film | grep 'not found'"; then echo "✖ $what: see above"; bad=1; docker rm -f "$box" >/dev/null; box=; continue; fi
  # The same process goes on inside, so the tests find its window. With --pid host it finds itself, too.
  # Our own environment names a graphics driver by a file that other systems call otherwise.
  printf '#!/bin/sh\nunset VK_ICD_FILENAMES\nexec nsenter -t %s -m -- %s/bin/peebee-native "$@"\n' "$pid" "$app" >"$own/app"; chmod +x "$own/app"
  if PEEBEE_NATIVE="$own/app" e2e/run.sh player APP-3490 APP-34950 >"$own/said" 2>&1 && PEEBEE_NATIVE="$own/app" e2e/run.sh native APP-4790 >"$own/said" 2>&1; then echo "✔ $what"; else bad=1; grep '^✖\|Error' "$own/said" | sort -u; echo "✖ $what"; fi
  docker rm -f "$box" >/dev/null; box=
done
exit "$bad"
