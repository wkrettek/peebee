#!/bin/sh
# Plays films with build/peebee-app-*.tar.gz on clean systems that have only what docs/desktop-app.md asks for, and no
# ffmpeg. The app runs in a container's files. The screen, the sound server and the tests that look and listen are ours.
# Needs Docker, root, and what e2e/run.sh player needs.    tools/try-app.sh [debian13 ubuntu fedora arch]
set -eu
cd "$(dirname "$0")/.."
version=$(cat VERSION)
archive="$PWD/build/peebee-app-$version-linux-x86-64.tar.gz"; [ -f "$archive" ] || tools/archive-app.sh
# The release builds the server in the folder it archives. An ordinary build leaves it in build/.
server="$PWD/build/peebee-$version-linux-x86-64/peebee"
if [ -z "${PEEBEE:-}" ] && [ -x "$server" ]; then export PEEBEE="$server"; fi
[ $# -gt 0 ] || set -- debian13 ubuntu fedora arch
bad=0 own=$(mktemp -d /tmp/try-app.XXXXXX) box=
trap '[ -z "$box" ] || docker rm -f "$box" >/dev/null; rm -rf "$own"' EXIT
trap 'exit 1' HUP INT TERM
tar xzf "$archive" -C "$own"; app=$(echo "$own"/peebee-app-*)
# nsenter needs root. On a hosted runner start the tests with it, so the app keeps the PID the tests follow.
trial() {
  if [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ "$(id -u)" != 0 ]; then
    sudo -n env PATH="$(dirname "$(command -v node)"):/usr/bin:/bin" MEDIA="${MEDIA:-/tmp/peebee-media}" \
      PEEBEE="${PEEBEE:-$PWD/build/peebee}" PEEBEE_CLIENT="$own/app" e2e/run.sh "$@"
  else
    PEEBEE_CLIENT="$own/app" e2e/run.sh "$@"
  fi
}
for what in "$@"; do
  apt='apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends mesa-vulkan-drivers libvulkan1 libwayland-client0 libxkbcommon0 libxcb-randr0 libharfbuzz0b libfontconfig1 libpulse0 fonts-dejavu-core >/dev/null'
  case "$what" in
    debian13) from=debian:13-slim how="$apt" ;; ubuntu) from=ubuntu:24.04 how="$apt" ;;
    fedora) from=fedora:43 how='dnf install -y -q mesa-vulkan-drivers vulkan-loader libwayland-client libxkbcommon libxcb harfbuzz fontconfig pulseaudio-libs dejavu-sans-fonts >/dev/null' ;;
    arch) from=archlinux:latest how='pacman -Syu --noconfirm --quiet vulkan-swrast vulkan-icd-loader wayland libxkbcommon libxcb harfbuzz fontconfig libpulse ttf-dejavu >/dev/null' ;;
    *) echo "try-app: what is $what?" >&2; exit 1 ;;
  esac
  if ! printf 'FROM %s\nRUN %s\n' "$from" "$how" | docker build -q --network host --build-arg HTTPS_PROXY --build-arg HTTP_PROXY -t "peebee-app-$what" - >/dev/null; then echo "✖ $what: no such system here"; bad=1; continue; fi
  # The tests read in /dev/shm what is on the app's screen.
  box=$(docker run -d --network host --pid host -v /tmp:/tmp -v /dev/shm:/dev/shm "peebee-app-$what" sleep 3600); pid=$(docker inspect -f '{{.State.Pid}}' "$box")
  if docker exec "$box" sh -c "command -v ffmpeg || ldd $app/bin/peebee-client | grep -E 'not found|libva|libdrm'"; then echo "✖ $what: see above"; bad=1; docker rm -f "$box" >/dev/null; box=; continue; fi
  # The same process goes on inside, so the tests find its window. With --pid host it finds itself, too.
  # Our own environment names a graphics driver by a file that other systems call otherwise.
  printf '#!/bin/sh\nunset VK_ICD_FILENAMES\nexec nsenter -t %s -m -- %s/bin/peebee-client "$@"\n' "$pid" "$app" >"$own/app"; chmod +x "$own/app"
  if trial player APP-3490 APP-34950 >"$own/said" 2>&1 && trial native APP-4790 >"$own/said" 2>&1; then echo "✔ $what"; else bad=1; grep -E '^✖|Error' "$own/said" | sort -u | grep . || tail -20 "$own/said"; echo "✖ $what"; fi
  docker rm -f "$box" >/dev/null; box=
done
exit "$bad"
