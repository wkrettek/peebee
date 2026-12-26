#!/bin/sh
# Unpacks build/peebee-app-*.tar.gz on clean systems, in containers, with only what docs/desktop-app.md asks for, and looks
# whether its window opens.    tools/try-app.sh [debian13 ubuntu fedora arch]
set -eu
cd "$(dirname "$0")/.."
archive="$PWD/build/peebee-app-$(cat VERSION)-linux-x86-64.tar.gz"; [ -f "$archive" ] || tools/archive-app.sh
[ $# -gt 0 ] || set -- debian13 ubuntu fedora arch
bad=0
for what in "$@"; do
  apt='apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends libmpv2 mesa-vulkan-drivers libvulkan1 libwayland-client0 libxkbcommon0 libxcb-randr0 libharfbuzz0b libfontconfig1 fonts-dejavu-core'
  case "$what" in
    debian13) from=debian:13-slim how="$apt xvfb xdotool >/dev/null" ;; ubuntu) from=ubuntu:24.04 how="$apt xvfb xdotool >/dev/null" ;;
    fedora) from=fedora:43 how='dnf install -y -q mpv-libs mesa-vulkan-drivers vulkan-loader libwayland-client libxkbcommon libxcb harfbuzz fontconfig dejavu-sans-fonts xorg-x11-server-Xvfb xdotool >/dev/null' ;;
    arch) from=archlinux:latest how='pacman -Syu --noconfirm --quiet mpv vulkan-swrast vulkan-icd-loader wayland libxkbcommon libxcb harfbuzz fontconfig ttf-dejavu xorg-server-xvfb xdotool >/dev/null' ;;
    *) echo "try-app: what is $what?" >&2; exit 1 ;;
  esac
  if ! printf 'FROM %s\nRUN %s\n' "$from" "$how" | docker build -q --network host --build-arg HTTPS_PROXY --build-arg HTTP_PROXY -t "peebee-app-$what" - >/dev/null; then echo "✖ $what: no such system here"; bad=1; continue; fi
  if docker run --rm -i -v "$archive:/app.tar.gz:ro" "peebee-app-$what" sh -s <<'IN'
set -eu
mkdir -p ~/.local; tar xzf /app.tar.gz -C /tmp; cd /tmp/peebee-app-*/; cp -r bin lib share ~/.local/
if ldd ~/.local/bin/peebee-native ~/.local/bin/peebee-player | grep 'not found'; then exit 1; fi
# Something that isn't a film has to end with an X: then mpv took its settings and could start.
sleep 2 | timeout 5 ~/.local/bin/peebee-player /etc/hostname 0 64 36 1 1 going known 2>/tmp/said | head -c 1 | grep -q X || { echo "  the player doesn't work: $(cat /tmp/said)"; exit 1; }
if [ -s /tmp/said ]; then cat /tmp/said; exit 1; fi
Xvfb :7 -screen 0 1280x800x24 >/dev/null 2>&1 & export DISPLAY=:7; sleep 2
~/.local/bin/peebee-native >/tmp/said 2>&1 & app=$!
n=0; until xdotool search --name '^Peebee' >/dev/null 2>&1; do n=$((n + 1)); [ $n -lt 40 ] && kill -0 $app 2>/dev/null || { echo "  no window: $(cat /tmp/said)"; exit 1; }; sleep 0.5; done
sleep 3; kill -0 $app || { echo "  it ended: $(cat /tmp/said)"; exit 1; }
IN
  then echo "✔ $what"; else bad=1; echo "✖ $what"; fi
done
exit "$bad"
