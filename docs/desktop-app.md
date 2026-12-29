# The desktop app

## Apple Silicon Macs

Use macOS 15 or later, the Xcode Command Line Tools and Homebrew. From the repository root, run

```sh
tools/setup.sh mac
. ~/.peebee/env
clients/build.sh mac
open build/Peebee.app
```

The first build compiles FFmpeg and dav1d. You can move the whole app to Applications.
It uses Metal for display, Core Audio for sound and the processor for decoding.
The build signs the app locally. It has no Apple notarization.

## Linux

For computers with an Intel or AMD processor that supports x86-64-v3. Tried on Debian 13, Ubuntu 24.04,
Fedora 43 and Arch. Debian 12 is too old. You also need a Peebee or Jellyfin server at home.

## What you need

A graphics driver with Vulkan. Most desktops have one already:

| | |
|---|---|
| Debian, Ubuntu | `sudo apt install mesa-vulkan-drivers` |
| Fedora | `sudo dnf install mesa-vulkan-drivers` |
| Arch | `sudo pacman -S vulkan-icd-loader`, and `vulkan-intel` or `vulkan-radeon` |

With an Nvidia card, its own driver brings Vulkan along.

## Install

Download the archive and its `.sha256` file from the same release. Stop if the check fails.

```sh
sha256sum -c peebee-app-0.1.0-linux-x86-64.tar.gz.sha256
tar xzf peebee-app-0.1.0-linux-x86-64.tar.gz
cd peebee-app-0.1.0-linux-x86-64
mkdir -p ~/.local
cp -r bin lib share ~/.local/
```

It is in the menu as Peebee. From a terminal, it is
`~/.local/bin/peebee-client`.

**Update:** the same again with the new archive (if upgrading from an older 3-binary release, also delete `~/.local/bin/peebee-native`, `~/.local/bin/peebee-film`, and `~/.local/bin/peebee-film-chip`). **Remove:** delete `~/.local/bin/peebee-client`, `~/.local/lib/peebee`, `~/.local/share/peebee`, `~/.local/share/doc/peebee`,
`~/.local/share/applications/peebee.desktop` and `~/.local/share/icons/hicolor/scalable/apps/peebee.svg`.

If it doesn't open from the menu, start it in a terminal to see why. If it says `could not open a window`, the Vulkan driver is missing. `vulkaninfo --summary` shows which ones there are.

## Films on the graphics chip

This is new, and **nobody has tried it on a real chip yet**. Peebee lets the graphics chip decode a film if it can (VA-API, so
AMD and Intel), and the processor does the rest. You needn't set anything. The player's quality menu says which of the two it is. If the chip's driver fails, the film goes on with the processor.

**If a picture looks wrong, choose Settings → Video decoding → Processor.** It counts from the next film on. Choose it too if you
want the strictest sandbox: with the chip, Landlock restricts reads to system and graphics-driver paths (blocking your home folder on
Linux kernels with Landlock) and seccomp blocks writes, starting programs, and the network. With the processor, seccomp blocks all
filesystem and driver access.

Most desktops have what it needs. If not: on Debian and Ubuntu `sudo apt install libva2 libva-drm2 va-driver-all`.

To find out what your chip gets right, run `graphics-check/check.sh` in the folder that you unpacked. It plays six short films,
changes nothing, and writes `chip-report.txt`. Nothing in it says who you are, so please [send it to us](https://github.com/wkrettek/peebee/issues/136).

## Choose a server

On the first start, choose a nearby server. If yours is missing, choose **Add server** and enter
its address. Once you sign in, Peebee remembers the server and opens it next time.

Use **Settings** → **Switch server** to go to another server. Each keeps its own sign-in.
**Sign out** keeps the server and your name. From the sign-in page, use the arrow at the top
left or press Escape to go back to the list. **Remove** forgets that server on this device and
signs you out of it if it can be reached. Its libraries stay where they are.

## Report a playback problem

The easiest way is "Give feedback" in the app, or F8. If the app doesn't open, or for more detail, check the [open issues](https://github.com/wkrettek/peebee/issues) for the same problem or
[open an issue](https://github.com/wkrettek/peebee/issues/new) with the details below.

- The app's release tag or source commit, your Linux distribution and version, and the server type and version if you know them.
- What you did, what you expected, and what happened. For a jump, give the position you asked for and the position or picture you got.
- The kind of film if you know it, such as MKV with H.264 video and AAC sound. Say if the problem also happens in a browser.

For a slow start, a stalled jump or a wrong picture, close the app and use this command to open it with playback tracing.

```sh
PEEBEE_TRACE=1 ~/.local/bin/peebee-client
```

Repeat the steps and include a short excerpt of the terminal output around the problem. Remove any sign-in keys,
playback URLs, or addresses and file paths you want to keep private. For possible security problems, follow the
[private reporting instructions](https://github.com/wkrettek/peebee/blob/main/SECURITY.md).
