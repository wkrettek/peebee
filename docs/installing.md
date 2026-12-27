# Installing on Linux

For computers with systemd and an Intel or AMD processor that supports x86-64-v3. Tried on Debian 12 and 13,
Ubuntu 24.04 and 26.04, Fedora 43 and Arch. Ubuntu 22.04 is too old.

Rather a container? See [Running it in a container](container.md).

## What you need

**Processor.** The server download, container and Linux app use x86-64-v3. On Debian or Ubuntu, check on
the computer that will run them. This should print `x86-64-v3 (supported, searched)`.

```sh
LC_ALL=C /lib64/ld-linux-x86-64.so.2 --help | grep x86-64-v3
```

**ffmpeg**, from your system: `sudo apt install ffmpeg`, or `sudo pacman -S ffmpeg`. Fedora's own can't make H.264, so
take the one from [RPM Fusion](https://rpmfusion.org).

**curl**, only if your server should [send reports of faults](reporting-faults.md) by itself.

## Install

If you already use Jellyfin, start with [Moving from Jellyfin](moving-from-jellyfin.md).

Take the newest `peebee-0.1.0-linux-x86-64.tar.gz` from [Releases](https://github.com/wkrettek/peebee/releases). If there is
none yet, run `tools/archive.sh` in the repository, then `cd build`.

Keep the matching `.sha256` file beside the archive. Download both from the same release. The local build makes both.
Check the archive before unpacking it. Stop if the check fails.

```sh
sha256sum -c peebee-0.1.0-linux-x86-64.tar.gz.sha256
tar xzf peebee-0.1.0-linux-x86-64.tar.gz
cd peebee-0.1.0-linux-x86-64
sudo ./install.sh
```

On a fresh install, only this computer can reach Peebee. Keep it that way until you have made your account.
Anyone who can reach a new server can make the first account, which is the administrator.

Peebee starts with the computer from now on.

**Coming from Jellyfin?** Don't make an account. Read [Moving from Jellyfin](moving-from-jellyfin.md) first: the installer
takes everything over, but only into a Peebee that nobody has set up yet.

**Your films** may be anywhere, but the user `peebee` has to be allowed to read them. Home folders are usually closed to
others, on Ubuntu too. For films in `/home/anna/Videos`, let Peebee pass through `/home/anna`, without seeing what else is there:

```sh
sudo setfacl -m u:peebee:x /home/anna
```

In the app, type the whole path under **Find a folder**, `/home/anna/Videos`: Peebee can't list the folders before it.
`sudo -u peebee ls /home/anna/Videos` shows whether that is enough. If `setfacl` is missing, install the package `acl`. When a
scan meets a folder that it may not read, `journalctl -u peebee` names it.

| | |
|---|---|
| Your data | `/var/lib/peebee` |
| Options | `/etc/peebee.conf`, then `sudo systemctl restart peebee` |
| What it says | `journalctl -u peebee` |
| Stop and start | `sudo systemctl stop peebee`, `sudo systemctl start peebee` |

## Your first library

1. On the server, open the address the installer printed, usually `http://localhost:8096`. If another program
   uses that port, Peebee picks a different one.
2. On **Welcome to Peebee**, fill in **Name**, **Password** and **Password again**. Choose **Create account**.
3. On **Add a library**, choose **Films** or **Shows** and give the library a name. Open folders until **Folder**
   shows the path on the server, for example `/srv/films`. Only folders are listed, so you won't see the films here.
4. Choose **Add library**. Your films or shows appear on **Home** as Peebee finds them. If you chose **Back**,
   you can start again with **Settings**, then **Add library**.
3. On **Add a library**, choose **Films**, **Shows** or **Music**, then give the library a name. Open folders until **Folder**
   shows the path on the server, for example `/srv/films`. For music, choose the folder that contains the artist folders.
   Inside each artist folder, put tagged MP3 or FLAC tracks in their album folders.
4. Choose **Add library**. Open the library from **Home** as Peebee finds your files. If you chose **Back**,
   you can start again with **Add library** on **Home**.

**No browser on the server?** If you use SSH, run this on your own computer, replacing `nas` with your SSH
host and `8096` with the port the installer printed.

```sh
ssh -N -L 127.0.0.1:18096:127.0.0.1:8096 nas
```

Leave it running, open `http://127.0.0.1:18096` and follow steps 2 to 4. Press Ctrl+C in the terminal to finish.

## Other devices at home

Once you have your account, add `--public` to `PEEBEE_OPTIONS` in `/etc/peebee.conf`. If the line was empty
after the equals sign, it now reads `PEEBEE_OPTIONS=--public`. Keep any other options you have.

Run `sudo systemctl restart peebee`. On another device at home, use the server's name or IP address and the
port the installer printed, for example `http://192.168.1.20:8096`. Sign in with the account you made.

## Give feedback

Choose **Give feedback** in Settings or press **F8** to suggest an idea or report a problem.
You can also [open an issue](https://github.com/wkrettek/peebee/issues/new). For server problems, this prints a diagnostic report.

```sh
sudo /opt/peebee/peebee --report
```

It says which system and which version this is, how the server is doing and what went wrong lately. It names no films, folders
or people, and it sends nothing: you read it, and paste it if you like. If the server doesn't start, it works all the same.

## Delete films from the apps

Installed like this, Peebee can only read your films, so deleting one from an app fails. To allow it, run
`sudo systemctl edit peebee`, add these lines with your own folder, and restart it with `sudo systemctl restart peebee`:

```ini
[Service]
ReadWritePaths=/srv/films
```

The user `peebee` also needs the right to write there. **What is deleted is gone for good, files and all.** Only the first
administrator may do it, until you allow somebody else.

## Convert films on the graphics chip

This is new, and **nobody has tried it on a real chip yet**. It is meant for AMD and Intel (VA-API). Run
`/opt/peebee/peebee --check-video` first. If it says "right pictures" for "all on the chip", choose VA-API as hardware
acceleration in the dashboard of Jellyfin's web client, under Playback, Transcoding, with the device
`/dev/dri/renderD128`. If the chip fails, the film goes on in software, and `journalctl -u peebee` says so. HDR and drawn-in
subtitles are still done in software. To stop using it, choose "None" there.

## Update

Unpack the new archive and run its `sudo ./install.sh`. Your data and options stay, and people stay signed in. If the new
version doesn't start, the script says so, and the old one is in `/opt/peebee.old`. See also [Updating](updating.md).

## Remove

`sudo ./install.sh --remove` takes the program and the service away. Your data stays until you delete `/var/lib/peebee`
yourself.

## From outside your home

Peebee has no HTTPS of its own. [Watching from outside your home](https.md) says how to put Caddy or nginx in front of it.
