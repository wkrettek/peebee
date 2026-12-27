#!/bin/sh
# Installs build/peebee-*.tar.gz on clean systems with systemd, in containers, as someone at home would: install, set up,
# play, update, a program that doesn't start, remove.    tools/try-install.sh [debian12 debian13 ubuntu ubuntu26 fedora arch]
# Needs docker. The films are those of the tests. With the reference too (tools/setup.sh reference), a real
# Jellyfin is used a little, and then moves in.
set -eu
cd "$(dirname "$0")/.."
archive="build/peebee-$(cat VERSION)-linux-x86-64.tar.gz"; [ -n "${MEDIA:-}" ] || { echo 'try-install: run . ~/.peebee/env first' >&2; exit 1; }
[ $# -gt 0 ] || set -- debian12 debian13 ubuntu ubuntu26 fedora arch
e2e/fixtures.sh "$MEDIA"
bad=0 left=""
if [ -x "${JELLYFIN:-}" ]; then left="$(mktemp -d)"; trap 'rm -rf "$left"' EXIT; e2e/run.sh leave "$left/jellyfin" | tail -1 >"$left/token"; echo "$MEDIA" >"$left/media"; fi
for what in "$@"; do
  apt='apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd ffmpeg curl >/dev/null'
  case "$what" in
    debian12) from=debian:12-slim how="$apt" ;; debian13) from=debian:13-slim how="$apt" ;; ubuntu) from=ubuntu:24.04 how="$apt" ;; ubuntu26) from=ubuntu:26.04 how="$apt" ;;
    fedora) from=fedora:43 how='dnf install -y -q systemd ffmpeg-free curl hostname util-linux >/dev/null' ;; arch) from=archlinux:latest how='pacman -Syu --noconfirm --quiet ffmpeg curl inetutils >/dev/null' ;;
    *) echo "try-install: what is $what?" >&2; exit 1 ;;
  esac
  if ! printf 'FROM %s\nENV container=docker\nRUN %s\nCMD ["/lib/systemd/systemd"]\n' "$from" "$how" | docker build -q --network host --build-arg HTTPS_PROXY --build-arg HTTP_PROXY -t "peebee-try-$what" - >/dev/null; then echo "✖ $what: no such system here"; bad=1; continue; fi
  box="$(docker run -d --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp:exec -v "$MEDIA:/srv/films:ro" "peebee-try-$what")"
  sleep 3
  # Newer ones need version 2 of the kernel's control groups. Where Docker gives them version 1, they get their own.
  if ! docker exec "$box" true 2>/dev/null; then
    box="$(docker run -d --rm --privileged --cgroupns=private --tmpfs /run --tmpfs /tmp:exec -v "$MEDIA:/srv/films:ro" "peebee-try-$what" \
      sh -c 'umount -R /sys/fs/cgroup; mount -t cgroup2 none /sys/fs/cgroup && exec /lib/systemd/systemd')"; sleep 5
  fi
  # Where that doesn't work either, only the program is tried.
  if ! docker exec "$box" true 2>/dev/null; then box="$(docker run -d --rm -v "$MEDIA:/srv/films:ro" "peebee-try-$what" sleep 600)"; fi
  docker cp -q "$archive" "$box:/root/peebee.tar.gz"; docker cp -q packaging/try.sh "$box:/root/try.sh"; docker cp -q packaging/play.sh "$box:/root/play.sh"
  if [ -n "$left" ]; then for f in jellyfin token media; do docker cp -q "$left/$f" "$box:/root/$f"; done; fi
  if docker exec "$box" sh ${TRACE:+-x} /root/try.sh; then echo "✔ $what"; else bad=1; echo "✖ $what"; docker exec "$box" journalctl -u peebee -o cat --no-pager 2>/dev/null | tail -15; fi
  docker stop -t 2 "$box" >/dev/null
done
exit "$bad"
