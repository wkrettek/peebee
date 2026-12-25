# Installing on Linux

For computers with systemd and an Intel or AMD processor (x86-64). Tried on Debian 12 and 13 and on Ubuntu 24.04. The
program also runs on Fedora 43 and Arch. Ubuntu 22.04 is too old.

Rather a container? See [Running it in a container](container.md).

## What you need

**ffmpeg**, from your system: `sudo apt install ffmpeg`, or `sudo pacman -S ffmpeg`. Fedora's own can't make H.264, so
take the one from [RPM Fusion](https://rpmfusion.org).

## Install

There is no release to download yet. Until then, `tools/archive.sh` builds the archive from this repository.

```sh
tar xzf peebee-0.1.0-linux-x86-64.tar.gz
cd peebee-0.1.0-linux-x86-64
sudo ./install.sh --public
```

`--public` lets other devices at home reach it. Without it, only this computer can. The script is short, so read it
first if you like. It says at which address to open Peebee. **Make your account right away:** until then, anyone who can
reach the server can make the first one, and that is the administrator.

Peebee starts with the computer from now on.

**Coming from Jellyfin?** Don't make an account. Read [Moving from Jellyfin](moving-from-jellyfin.md) first: the installer
takes everything over, but only into a Peebee that nobody has set up yet.

**Your films** may be anywhere, but the user `peebee` has to be allowed to read them. If a folder shows up empty:
`sudo -u peebee ls /path/to/films`. A common reason is a home folder that is closed to others.

| | |
|---|---|
| Your data | `/var/lib/peebee` |
| Options | `/etc/peebee.conf`, then `sudo systemctl restart peebee` |
| What it says | `journalctl -u peebee` |
| Stop and start | `sudo systemctl stop peebee`, `sudo systemctl start peebee` |

## Update

Unpack the new archive and run its `sudo ./install.sh`. Your data and options stay, and people stay signed in. If the new
version doesn't start, the script says so, and the old one is in `/opt/peebee.old`. See also [Updating](updating.md).

## Remove

`sudo ./install.sh --remove` takes the program and the service away. Your data stays until you delete `/var/lib/peebee`
yourself.

## From outside your home

Peebee has no HTTPS of its own. Put Caddy or nginx in front of it first.
