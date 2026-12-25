#!/bin/sh
# Installs Peebee as a service that starts with the computer, or updates it. Run it from the unpacked archive:
#   sudo ./install.sh              for this computer only
#   sudo ./install.sh --public     so that other devices at home can reach it too
#   sudo ./install.sh --public --jellyfin /var/lib/jellyfin
#                                  and takes over from Jellyfin: see docs/moving-from-jellyfin.md. Add
#                                  --folder /media=/mnt/films if a folder has another name here
#   sudo ./install.sh --remove     takes it away again, but not your data
#
# What it touches: /opt/peebee (the program), /etc/peebee.conf (your options, written once and then left alone),
# /etc/systemd/system/peebee.service, the user `peebee`, and /var/lib/peebee (your data, which it never deletes).
set -eu
cd "$(dirname "$0")"
say() { echo "peebee: $*"; }
stop() { say "$*" >&2; exit 1; }

public='' remove='' jellyfin='' once=''
while [ $# -gt 0 ]; do
  case "$1" in
    --remove) remove=yes ;;
    --public) public=--public ;;
    --jellyfin) [ -d "${2:-}" ] || stop "--jellyfin needs Jellyfin's data folder, such as /var/lib/jellyfin"; jellyfin="$2"; shift ;;
    --folder)
      case "${2:-}" in *' '* | *'"'*) stop 'a folder with a space or a quote in its name has to be moved by hand: see docs/moving-from-jellyfin.md' ;; /*=/*) ;; *) stop '--folder needs both names, like /media=/mnt/films' ;; esac
      once="$once --folder $2"; shift ;;
    *) stop "unknown option $1. There are --public, --jellyfin, --folder and --remove" ;;
  esac
  shift
done
[ "$(id -u)" = 0 ] || stop 'please run it with sudo'
[ -d /run/systemd/system ] || stop "this computer doesn't use systemd. Start ./peebee by hand: ./peebee --help"

if [ -n "$remove" ]; then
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

if [ -n "$jellyfin" ]; then
  if [ -e /var/lib/peebee/in-use ]; then stop 'the Peebee here is set up already, so nothing can move in any more. Its data is in /var/lib/peebee'; fi
  if systemctl is-active --quiet jellyfin; then stop 'Jellyfin is still running. Stop it, and keep it from starting again: systemctl disable --now jellyfin'; fi
  [ -e "$jellyfin/data/jellyfin.db" ] || jellyfin="$jellyfin/data"
  [ -e "$jellyfin/data/jellyfin.db" ] || stop "there is no data/jellyfin.db in ${jellyfin%/data}. Give the folder that Jellyfin calls its data path"
fi

nologin="$(command -v nologin || echo /usr/sbin/nologin)"
id peebee >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/peebee --no-create-home --shell "$nologin" peebee
# For the graphics chip.
for g in render video; do if getent group "$g" >/dev/null; then usermod -aG "$g" peebee; fi; done

if [ -n "$jellyfin" ]; then
  # Films that Jellyfin could read because of its groups, Peebee can read too.
  if id jellyfin >/dev/null 2>&1; then for g in $(id -Gn jellyfin); do [ "$g" = root ] || usermod -aG "$g" peebee; done; fi
  # Peebee may not look into Jellyfin's folder, so it gets a copy of what it needs, for as long as the move takes.
  install -d -m 700 -o peebee -g peebee /var/lib/peebee
  rm -rf /var/lib/peebee/from-jellyfin
  mkdir -p /var/lib/peebee/from-jellyfin/data /var/lib/peebee/from-jellyfin/root
  for f in jellyfin.db jellyfin.db-wal device.txt; do if [ -e "$jellyfin/data/$f" ]; then cp "$jellyfin/data/$f" /var/lib/peebee/from-jellyfin/data/; fi; done
  cp -R "$jellyfin/root/default" /var/lib/peebee/from-jellyfin/root/
  chown -R peebee:peebee /var/lib/peebee/from-jellyfin
  chmod -R u=rwX,go= /var/lib/peebee/from-jellyfin
  # Only for this start. It would be gone after a restart of the computer too.
  mkdir -p /run/systemd/system/peebee.service.d
  printf '[Service]\nEnvironment="PEEBEE_ONCE=--jellyfin /var/lib/peebee/from-jellyfin%s"\nRestart=no\n' "$once" >/run/systemd/system/peebee.service.d/move.conf
fi
# Folders of films that it can't look into. The scan would only find them empty.
closed() {
  find /var/lib/peebee/from-jellyfin/root/default -name '*.mblink' | while read -r link; do
    folder="$(tr -d '\357\273\277\r\n' <"$link")"
    for r in $(echo "$once" | sed 's/--folder//g'); do case "$folder/" in "${r%%=*}"/*) folder="${r#*=}${folder#"${r%%=*}"}" ;; esac; done
    runuser -u peebee -- ls "$folder" >/dev/null 2>&1 || say "it may not read $folder. That belongs to $(stat -c '%U and the group %G' "$folder" 2>/dev/null || echo 'someone else'). Give the user peebee that right, for example with its group, and then: systemctl restart peebee"
  done
}
moved() { if [ -n "$jellyfin" ]; then rm -rf /run/systemd/system/peebee.service.d /var/lib/peebee/from-jellyfin; systemctl daemon-reload; fi; }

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

# It says where it can be reached once it serves. Moving years of history in can take a while, so then only a stop counts.
at='' n=0
while [ $n -lt 20 ] || { [ -n "$jellyfin" ] && systemctl is-active --quiet peebee; }; do
  n=$((n + 1))
  at="$(said | sed -n 's|^peebee: \(http://localhost:[0-9]*\)$|\1|p' | tail -1)"
  [ -z "$at" ] || break
  sleep 0.5
done
if [ -z "$at" ]; then
  said | tail -5 >&2
  if [ -n "$jellyfin" ]; then
    systemctl disable --quiet --now peebee 2>/dev/null || true
    closed >&2
    moved
    stop "nothing was moved, and nothing in Jellyfin's folder has changed. Put right what it says above, and run this again"
  fi
  if [ -d /opt/peebee.old ]; then stop "$new doesn't start. $old is in /opt/peebee.old: see docs/updating.md for going back"; fi
  stop "$new doesn't start. What it said is above"
fi
if [ -n "$jellyfin" ]; then
  said | grep -v '^peebee: http\|^Started' || true
  closed
  moved
fi
rm -rf /opt/peebee.old
if [ -n "$old" ]; then say "updated from $old to $new"; else say "installed $new"; fi
if grep -q '^PEEBEE_OPTIONS=.*--public' /etc/peebee.conf; then
  say "open $at here, or http://ADDRESS-OF-THIS-COMPUTER:${at##*:} on another device"
else
  say "open $at on this computer. For other devices, add --public to PEEBEE_OPTIONS in /etc/peebee.conf"
fi
[ -n "$old$jellyfin" ] || say 'make your account now: until then anyone who can reach it can'
