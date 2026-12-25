#!/bin/sh
# Runs inside a clean system: see tools/try-install.sh.
set -eu
. "$(dirname "$0")/play.sh"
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

# New ones that go wrong. Each time the one before is back by itself, with everybody still signed in.
cp peebee good; cp peebee /srv/good; chmod 755 /srv/good
# A program that is version 9.9.9, does this first, and then what the real one does.
new() { { echo '#!/bin/sh'; echo 'case "$1" in --version) echo "peebee 9.9.9"; exit ;; esac'; printf '%s\n' "$1"; echo 'exec /srv/good "$@"'; } >peebee; }
lays='d=/var/lib/peebee; case "$*" in *--restore*) ;; *) mkdir -p -m 700 $d/copies; c=$d/copies/peebee-2099-01-01T00-00-0$(ls $d/copies | grep -c 2099)-update.db; [ ! -s $d/peebee.db-wal ] || cp $d/peebee.db-wal $c-wal; cp $d/peebee.db $c; echo "peebee: this version lays out its data in another way. A copy of how it was is in $c" >&2; esac'
back() {
  if ./install.sh >/tmp/said 2>&1; then fail "$1: counts as installed"; fi
  grep -q 'peebee 9.9.9 doesn.t start' /tmp/said && grep -q "is back, and runs at $at. Nothing is lost" /tmp/said || fail "$1: $(cat /tmp/said)"
  [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail "$1: signed out"; [ "$(/opt/peebee/peebee --version)" = "$(./good --version)" ] || fail "$1: another version"
  [ ! -e /opt/peebee.old ] && [ ! -e /opt/peebee.new ] && [ ! -e /run/systemd/system/peebee.service.d ] || fail "$1: left something"; echo "  went back: $1"
}
new 'echo broken >&2; exit 1'; back "it doesn't start"
new "$lays; case \"\$*\" in *--restore*) ;; *) echo ruined >\$d/peebee.db; : >\$d/peebee.db-wal; echo 'peebee: could not start' >&2; exit 1 ;; esac"; back 'it stops after it changed the data'
grep -q ruined /var/lib/peebee/replaced-*.db || fail 'what was replaced is gone'
# One that says nothing for long is not waited for forever, so that is not tried here. One that says why is.
new "$lays; case \"\$*\" in *--restore*) ;; *) sleep 14 ;; esac"; ./install.sh >/tmp/said 2>&1 || fail "a slow one: $(cat /tmp/said)"
grep -q 'still busy with your data' /tmp/said && grep -q 'updated from .* to peebee 9.9.9' /tmp/said || fail "a slow one: $(cat /tmp/said)"
# No way back: it says so, and leaves the old one, the data and the copy where they are.
cp good peebee; ./install.sh >/dev/null; new "$lays; case \"\$*\" in *--restore*) echo 'no room' >&2 ;; *) echo ruined >\$d/peebee.db; : >\$d/peebee.db-wal ;; esac; exit 1"
if ./install.sh >/tmp/said 2>&1; then fail 'counts as installed'; fi; grep -q 'could not be put back: .*-update.db. Peebee is stopped now' /tmp/said || fail "no way back: $(cat /tmp/said)"
kept="$(sed -n 's/.*could not be put back: \(.*-update.db\). Peebee.*/\1/p' /tmp/said)"; [ -s "$kept" ] && [ -x /opt/peebee.old/peebee ] || fail 'something is gone'
# By hand, as docs/updating.md says.
runuser -u peebee -- /opt/peebee.old/peebee --data /var/lib/peebee --restore "$kept" 2>/dev/null; cp good peebee; ./install.sh >/tmp/said 2>&1 || fail "by hand: $(cat /tmp/said)"
[ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail 'not well again'; [ ! -e /opt/peebee.old ] || fail 'left the old one'
# Somebody stopped the installer while it waited, and the new one started all the same. Then that is the one to go back to.
new 'case "$*" in *--web*) sleep 6 ;; esac'; sed -i 's/9\.9\.9/9.9.8/' peebee; ./install.sh >/tmp/said 2>&1 & sleep 3; kill $!; wait $! || true; [ -d /opt/peebee.old ] || fail 'was too fast to be stopped'
n=0; until [ "$(code "$at/System/Ping" || true)" = 200 ]; do n=$((n + 1)); [ $n -lt 40 ] || fail 'did not start after all'; sleep 0.5; done
new 'exit 1'; if ./install.sh >/tmp/said 2>&1; then fail 'counts as installed'; fi; grep -q 'peebee 9.9.8 is back, and runs' /tmp/said || fail "after one that was stopped: $(cat /tmp/said)"
cp good peebee; ./install.sh >/dev/null
# No room for the new program: the old one never stops.
was="$(systemctl show -p MainPID peebee)"; cp -a /opt /tmp/opt; mount -t tmpfs -o "size=$(($(du -sk /opt | cut -f1) + 4000))k" tmpfs /opt; cp -a /tmp/opt/. /opt/
if ./install.sh >/tmp/said 2>&1; then fail 'installed without room'; fi; grep -q 'so nothing has changed' /tmp/said || fail "without room: $(cat /tmp/said)"
[ "$(systemctl show -p MainPID peebee)" = "$was" ] && [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] && [ ! -e /opt/peebee.new ] || fail 'without room: the old one was disturbed'; umount -l /opt

systemctl is-enabled --quiet peebee || fail 'does not start with the computer'
systemctl kill -s KILL peebee; sleep 7; [ "$(code $at/System/Ping)" = 200 ] || fail 'does not come back after a crash'
systemd-analyze security --no-pager peebee 2>/dev/null | tail -1
./install.sh --remove; [ ! -e /opt/peebee ] && [ -s /var/lib/peebee/peebee.db ] || fail 'removed too much or too little'
./install.sh >/dev/null; [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail 'the data did not come back'

# Moving in from a real Jellyfin, whose folder and films belong to others. Its films are under another name here.
if [ -d /root/jellyfin ]; then
  ./install.sh --remove >/dev/null; rm -rf /var/lib/peebee /etc/peebee.conf
  groupadd media; groupadd docker; useradd --system --home-dir /var/lib/jellyfin --groups media,docker jellyfin; mv /root/jellyfin /var/lib/jellyfin; chown -R jellyfin:jellyfin /var/lib/jellyfin; chmod 700 /var/lib/jellyfin
  mkdir -p /srv/closed && cp -R /srv/films/movies /srv/films/shows /srv/closed/ && chown -R root:media /srv/closed && chmod 750 /srv/closed
  was="$(cd /var/lib/jellyfin && find . -type f -exec cksum {} + | sort | cksum)"; names="--folder $(cat /root/media)=/srv/closed"
  move() { ./install.sh --public --jellyfin /var/lib/jellyfin "$@" >/tmp/said 2>&1; }
  printf '[Service]\nExecStart=/bin/sleep 600\n' >/etc/systemd/system/jellyfin.service; systemctl daemon-reload; systemctl start jellyfin
  # shellcheck disable=SC2086
  if move $names; then fail 'moved while Jellyfin was running'; fi; grep -q 'Jellyfin is still running' /tmp/said || fail "$(cat /tmp/said)"; systemctl stop jellyfin
  # In a container, where the folder has another name.
  db=data/jellyfin.db; [ -e /var/lib/jellyfin/$db ] || db=data/$db
  unshare -m sh -c "mount --bind /var/lib/jellyfin /mnt; exec sleep 600 <>/mnt/$db" & other=$!; sleep 1
  # shellcheck disable=SC2086
  if move $names; then fail 'moved while Jellyfin was running in a container'; fi; grep -q 'Jellyfin is still running' /tmp/said || fail "$(cat /tmp/said)"; kill $other; wait $other || true
  if move; then fail 'moved without the films'; fi; grep -q "isn't here.*--folder" /tmp/said && grep -q 'nothing was moved' /tmp/said || fail "$(cat /tmp/said)"
  clean() { [ ! -e /var/lib/peebee/from-jellyfin ] && [ ! -e /run/systemd/system/peebee.service.d ] || fail 'left what it only needed for the move'; }
  clean; [ ! -e /var/lib/peebee/in-use ] || fail 'half moved'
  # A copy that fails half way doesn't leave everybody's passwords behind.
  mkdir /tmp/half; cp -R "/var/lib/jellyfin/${db%/*}" /tmp/half/data
  if ./install.sh --jellyfin /tmp/half >/tmp/said 2>&1; then fail 'moved half a folder'; fi; grep -q 'root/default' /tmp/said || fail "$(cat /tmp/said)"; clean
  # One that takes longer than an ordinary start is not cut off.
  mv peebee /srv/peebee; printf '#!/bin/sh\ncase "$*" in *--jellyfin*) sleep 14 ;; esac\nexec /srv/peebee "$@"\n' >peebee; chmod 755 peebee /srv/peebee
  # shellcheck disable=SC2086
  move $names || fail "$(cat /tmp/said)"; cat /tmp/said; clean; grep -q 'moved in from Jellyfin: 2 users, 2 libraries' /tmp/said && ! grep -q 'may not read' /tmp/said || fail 'did not say what moved'
  # Only the group that the films need, though Jellyfin is in one that can become root too.
  grep -q 'peebee: joined the group media, to read /srv/closed/' /tmp/said || fail 'did not say which group it joined'; case " $(id -Gn peebee) " in *' docker '*) fail 'joined the group docker' ;; esac
  token="$(cat /root/token)"; [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail "Jellyfin's sign-in does not work"
  n=0; until curl -sf "$at/Items?recursive=true&includeItemTypes=Movie&isPlayed=true&ApiKey=$token" | grep -q '"Name":"Red Tide'; do n=$((n + 1)); [ $n -lt 40 ] || fail 'what was watched is not there'; sleep 0.5; done
  [ "$(cd /var/lib/jellyfin && find . -type f -exec cksum {} + | sort | cksum)" = "$was" ] || fail "changed Jellyfin's folder"
  systemctl restart peebee; sleep 2; [ "$(code "$at/Users/Me?ApiKey=$token")" = 200 ] || fail 'gone after a restart'; journalctl -u peebee -o cat --no-pager | tail -4 | grep -q 'set up already' && fail 'still tries to move'
  # shellcheck disable=SC2086
  if move $names; then fail 'moved twice'; fi; grep -q 'set up already' /tmp/said || fail "$(cat /tmp/said)"
  # A folder that nobody told it about.
  ./install.sh --remove >/dev/null; rm -rf /var/lib/peebee /etc/peebee.conf; gpasswd -d jellyfin media >/dev/null; gpasswd -d peebee media >/dev/null; chgrp docker /srv/closed/shows; chmod 751 /srv/closed; chmod 750 /srv/closed/movies /srv/closed/shows
  # shellcheck disable=SC2086
  move $names || fail "$(cat /tmp/said)"; grep -q 'may not read /srv/closed/movies, because /srv/closed/movies belongs to root and the group media' /tmp/said || fail "$(cat /tmp/said)"
  grep -q 'may not read /srv/closed/shows, .* and the group docker' /tmp/said && ! grep -q 'joined the group' /tmp/said || fail "joined, or did not say why not: $(cat /tmp/said)"
  echo '  moved in from a real Jellyfin'
fi
