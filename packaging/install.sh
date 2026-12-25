#!/bin/sh
# Installs Peebee as a service that starts with the computer, or updates it. Run it from the unpacked archive:
#   sudo ./install.sh              for this computer only
#   sudo ./install.sh --public     so that other devices at home can reach it too
#   sudo ./install.sh --remove     takes it away again, but not your data
#
# What it touches: /opt/peebee (the program), /etc/peebee.conf (your options, written once and then left alone),
# /etc/systemd/system/peebee.service, the user `peebee`, and /var/lib/peebee (your data, which it never deletes).
set -eu
cd "$(dirname "$0")"
say() { echo "peebee: $*"; }
stop() { say "$*" >&2; exit 1; }

public=''
case "${1:-}" in
  '' | --remove) ;;
  --public) public=--public ;;
  *) stop "unknown option $1. There are --public and --remove" ;;
esac
[ "$(id -u)" = 0 ] || stop 'please run it with sudo'
[ -d /run/systemd/system ] || stop "this computer doesn't use systemd. Start ./peebee by hand: ./peebee --help"

if [ "${1:-}" = --remove ]; then
  systemctl disable --now peebee 2>/dev/null || true
  rm -rf /etc/systemd/system/peebee.service /opt/peebee
  systemctl daemon-reload
  say 'removed. Your data is still in /var/lib/peebee, and your options in /etc/peebee.conf'
  exit 0
fi

# Everything that can go wrong comes before anything changes.
[ -x peebee ] && [ -d web ] || stop 'peebee or web is missing beside this script. Unpack the whole archive'
new="$(./peebee --version 2>&1)" || stop "this build doesn't run here: $new"
command -v ffmpeg >/dev/null && command -v ffprobe >/dev/null || stop 'ffmpeg is missing. Install it first, for example: apt install ffmpeg, or pacman -S ffmpeg'
if ! ffmpeg -hide_banner -encoders 2>/dev/null | grep -q ' libx264 '; then
  say "the ffmpeg here can't make H.264. Films that a device can't play as they are won't play on it."
  say 'On Fedora, install the ffmpeg from RPM Fusion (https://rpmfusion.org). Peebee uses it at once, without a new install'
fi

nologin="$(command -v nologin || echo /usr/sbin/nologin)"
id peebee >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/peebee --no-create-home --shell "$nologin" peebee
# For the graphics chip.
for g in render video; do if getent group "$g" >/dev/null; then usermod -aG "$g" peebee; fi; done

# The new one is put together beside the old, so that only the last step stops the server.
rm -rf /opt/peebee.new
mkdir -p /opt/peebee.new
cp -R peebee web VERSION LICENSE /opt/peebee.new/
chown -R root:root /opt/peebee.new
chmod -R u=rwX,go=rX /opt/peebee.new
if [ ! -e /etc/peebee.conf ]; then
  cat >/etc/peebee.conf <<CONF
# Options for the Peebee service. After a change: systemctl restart peebee
# --public lets other devices reach it, and --port N chooses the port. All of them: /opt/peebee/peebee --help
PEEBEE_OPTIONS=$public
CONF
elif [ -n "$public" ] && ! grep -q '^PEEBEE_OPTIONS=.*--public' /etc/peebee.conf; then
  say 'left /etc/peebee.conf as it is. To let other devices in, add --public to PEEBEE_OPTIONS there'
fi
install -m 644 peebee.service /etc/systemd/system/peebee.service
systemctl daemon-reload

old="$(/opt/peebee/peebee --version 2>/dev/null || true)"
systemctl stop peebee 2>/dev/null || true
# One that is still here is from an update that failed: it is the last that worked.
if [ -d /opt/peebee.old ]; then rm -rf /opt/peebee; elif [ -d /opt/peebee ]; then mv /opt/peebee /opt/peebee.old; fi
mv /opt/peebee.new /opt/peebee
# From here on, or the start of the old one may be taken for the new one's.
cursor="$(journalctl -n 1 --show-cursor -o cat | sed -n 's/^-- cursor: //p')"
said() { journalctl -u peebee ${cursor:+"--after-cursor=$cursor"} -o cat --no-pager 2>/dev/null; }
systemctl enable --quiet peebee
systemctl start peebee

# It says where it can be reached once it serves.
at=''
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  at="$(said | sed -n 's|^peebee: \(http://localhost:[0-9]*\)$|\1|p' | tail -1)"
  [ -z "$at" ] || break
  sleep 0.5
done
if [ -z "$at" ]; then
  said | tail -5 >&2
  if [ -d /opt/peebee.old ]; then stop "$new doesn't start. $old is in /opt/peebee.old: see docs/updating.md for going back"; fi
  stop "$new doesn't start. What it said is above"
fi
rm -rf /opt/peebee.old
if [ -n "$old" ]; then say "updated from $old to $new"; else say "installed $new"; fi
if grep -q '^PEEBEE_OPTIONS=.*--public' /etc/peebee.conf; then
  say "open $at here, or http://ADDRESS-OF-THIS-COMPUTER:${at##*:} on another device"
else
  say "open $at on this computer. For other devices, add --public to PEEBEE_OPTIONS in /etc/peebee.conf"
fi
[ -n "$old" ] || say 'make your account now: until then anyone who can reach it can'
