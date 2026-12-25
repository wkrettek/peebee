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
  [ -e "$jellyfin/data/jellyfin.db" ] || jellyfin="$jellyfin/data"
  [ -e "$jellyfin/data/jellyfin.db" ] || stop "there is no data/jellyfin.db in ${jellyfin%/data}. Give the folder that Jellyfin calls its data path"
  # It keeps its database open as long as it runs. That can be seen from here, also when it runs in a container.
  if systemctl is-active --quiet jellyfin || find -L /proc/[0-9]*/fd -maxdepth 1 -printf '%D:%i\n' 2>/dev/null | grep -qx "$(stat -L -c %d:%i "$jellyfin/data/jellyfin.db")"; then
    stop 'Jellyfin is still running. Stop it, and keep it from starting again: systemctl disable --now jellyfin, or if it is in a container, stop that'
  fi
fi

nologin="$(command -v nologin || echo /usr/sbin/nologin)"
id peebee >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/peebee --no-create-home --shell "$nologin" peebee
# For the graphics chip.
for g in render video; do if getent group "$g" >/dev/null; then usermod -aG "$g" peebee; fi; done

# What only this start needs. It goes away however this ends: everybody's passwords are in the copy of Jellyfin's data.
moving=''
over() {
  [ -z "$moving" ] || systemctl stop peebee 2>/dev/null || true
  rm -rf /run/systemd/system/peebee.service.d /var/lib/peebee/from-jellyfin; systemctl daemon-reload
}
trap over EXIT
trap 'exit 1' HUP INT TERM
# Jellyfin's folders of films, by their names here.
folders() {
  find /var/lib/peebee/from-jellyfin/root/default -name '*.mblink' | while read -r link; do
    folder="$(tr -d '\357\273\277\r\n' <"$link")"
    for r in $(echo "$once" | sed 's/--folder//g'); do case "$folder/" in "${r%%=*}"/*) folder="${r#*=}${folder#"${r%%=*}"}" ;; esac; done
    [ ! -d "$folder" ] || echo "$folder"
  done
}
# What keeps the user peebee out of a folder: that one, or one above it. Nothing if it may read it.
shut() {
  on='' rest="${1#/}/"
  while [ -n "$rest" ]; do on="$on/${rest%%/*}" rest="${rest#*/}"; runuser -u peebee -- test -x "$on" || { echo "$on"; return; }; done
  runuser -u peebee -- test -r "$1" || echo "$1"
}
if [ -n "$jellyfin" ]; then
  moving=yes
  # Peebee may not look into Jellyfin's folder, so it gets a copy of what it needs, for as long as the move takes.
  install -d -m 700 -o peebee -g peebee /var/lib/peebee
  rm -rf /var/lib/peebee/from-jellyfin
  mkdir -p /var/lib/peebee/from-jellyfin/data /var/lib/peebee/from-jellyfin/root
  for f in jellyfin.db jellyfin.db-wal device.txt; do if [ -e "$jellyfin/data/$f" ]; then cp "$jellyfin/data/$f" /var/lib/peebee/from-jellyfin/data/; fi; done
  cp -R "$jellyfin/root/default" /var/lib/peebee/from-jellyfin/root/
  # A folder of films that is closed to others: Peebee joins its group if Jellyfin is in it, and no other group. Never one
  # that can do more than read files, such as those that can become root.
  theirs=" $(id -Gn jellyfin 2>/dev/null || true) "
  folders | while read -r folder; do
    while at="$(shut "$folder")"; [ -n "$at" ]; do
      group="$(stat -c %G "$at")"
      case "$theirs" in *" $group "*) ;; *) break ;; esac
      case " $(id -Gn peebee) root sudo wheel admin docker podman lxd incus incus-admin libvirt libvirt-qemu kvm disk adm shadow staff systemd-journal " in *" $group "*) break ;; esac
      usermod -aG "$group" peebee; say "joined the group $group, to read $folder"
    done
  done
  chown -R peebee:peebee /var/lib/peebee/from-jellyfin
  chmod -R u=rwX,go= /var/lib/peebee/from-jellyfin
fi
# Folders of films that it still can't look into. The scan would only find them empty.
closed() {
  folders | while read -r folder; do
    at="$(shut "$folder")"
    [ -z "$at" ] || say "it may not read $folder, because $at belongs to $(stat -c '%U and the group %G' "$at"). Give the user peebee that right, and then: systemctl restart peebee"
  done
}

# The new one is put together beside the old, so that only the last step stops the server.
rm -rf /opt/peebee.new
mkdir -p /opt/peebee.new
cp -R peebee web VERSION LICENSE peebee.service /opt/peebee.new/ || { rm -rf /opt/peebee.new; stop 'the new version could not be put into /opt, so nothing has changed'; }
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

copies() { find /var/lib/peebee/copies -name '*-update.db' 2>/dev/null | sort; }
said() { journalctl -u peebee ${cursor:+"--after-cursor=$cursor"} -o cat --no-pager 2>/dev/null; }
# Starts what is in /opt/peebee, once, and waits until it answers. Then $at is where. It may take long to change how its
# data is laid out, or to move years of history in, and says so. Then only its end counts. Otherwise it gets two minutes.
start() {
  install -m 644 "$1/peebee.service" /etc/systemd/system/peebee.service
  mkdir -p /run/systemd/system/peebee.service.d
  { echo '[Service]'; echo 'Restart=no'; [ -z "$moving" ] || echo "Environment=\"PEEBEE_ONCE=--jellyfin /var/lib/peebee/from-jellyfin$once\""; } >/run/systemd/system/peebee.service.d/start.conf
  systemctl daemon-reload
  systemctl reset-failed peebee 2>/dev/null || true
  systemctl enable --quiet peebee
  # What it said before doesn't count.
  cursor="$(journalctl -n 1 --show-cursor -o cat | sed -n 's/^-- cursor: //p')"
  systemctl start peebee || true
  at='' n=0 told=''
  while systemctl is-active --quiet peebee; do
    at="$(said | sed -n 's|^peebee: \(http://localhost:[0-9]*\)$|\1|p' | tail -1)"
    # ffmpeg is here in any case, and can ask.
    if [ -n "$at" ] && env -u http_proxy ffmpeg -nostdin -v quiet -rw_timeout 5000000 -f data -i "http://127.0.0.1:${at##*:}/System/Ping" -map 0 -c copy -f null -; then return 0; fi
    n=$((n + 1)); sleep 0.5
    if [ -n "$moving" ] || said | grep -q 'lays out its data in another way'; then
      if [ $n -ge 20 ] && [ -z "$told" ]; then told=yes; say 'it is still busy with your data. Please let it finish'; fi
    elif [ $n -ge 240 ]; then break; fi
  done
  at=''; return 1
}

# One that is still in /opt/peebee.old is from an update that could not go back: it is the last that worked. Unless the new
# one runs, and only the installer was stopped too early.
if [ -d /opt/peebee.old ] && systemctl is-active --quiet peebee; then rm -rf /opt/peebee.old; fi
last=/opt/peebee; [ ! -d /opt/peebee.old ] || last=/opt/peebee.old
old="$("$last/peebee" --version 2>/dev/null || true)"
systemctl stop peebee 2>/dev/null || true
before="$(copies)"
if [ -d /opt/peebee.old ]; then rm -rf /opt/peebee; elif [ -d /opt/peebee ]; then mv /opt/peebee /opt/peebee.old; fi
mv /opt/peebee.new /opt/peebee
if ! start /opt/peebee; then
  said | tail -5 >&2
  systemctl stop peebee 2>/dev/null || true
  if [ -n "$jellyfin" ]; then
    systemctl disable --quiet peebee 2>/dev/null || true
    closed >&2
    stop "nothing was moved, and nothing in Jellyfin's folder has changed. Put right what it says above, and run this again"
  fi
  [ -d /opt/peebee.old ] || stop "$new doesn't start. What it said is above"

  # Back to the one before. If this one has changed how the data is laid out, then it made a copy first, and that goes
  # back too. Nobody could use it yet, so nothing is lost. What it replaces is kept beside it.
  say "$new doesn't start: what it said is above. Going back to $old" >&2
  kept="$(copies | while read -r c; do case "$before" in *"$c"*) ;; *) echo "$c"; break ;; esac; done)"
  if [ -n "$kept" ] && ! runuser -u peebee -- /opt/peebee/peebee --data /var/lib/peebee --restore "$kept" >&2; then
    stop "$new had changed your data already, and the copy from before that could not be put back: $kept. Peebee is stopped now. $old is in /opt/peebee.old, and docs/updating.md says how to go back by hand"
  fi
  rm -rf /opt/peebee.new; mv /opt/peebee /opt/peebee.new; mv /opt/peebee.old /opt/peebee; rm -rf /opt/peebee.new
  if [ ! -e /opt/peebee/peebee.service ]; then cp peebee.service /opt/peebee/; fi
  if ! start /opt/peebee; then said | tail -5 >&2; stop "$old doesn't start any more either, so it may not be the new version's fault. $old and your data are as they were before the update. What it said is above"; fi
  stop "$old is back, and runs at $at. Nothing is lost"
fi
if [ -n "$jellyfin" ]; then
  said | grep -v '^peebee: http\|^Started' || true
  closed
  moving=''
fi
rm -rf /opt/peebee.old
if [ -n "$old" ]; then say "updated from $old to $new"; else say "installed $new"; fi
if grep -q '^PEEBEE_OPTIONS=.*--public' /etc/peebee.conf; then
  say "open $at here, or http://ADDRESS-OF-THIS-COMPUTER:${at##*:} on another device"
else
  say "open $at on this computer. For other devices, add --public to PEEBEE_OPTIONS in /etc/peebee.conf"
fi
[ -n "$old$jellyfin" ] || say 'make your account now: until then anyone who can reach it can'
