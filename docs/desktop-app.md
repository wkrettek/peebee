# The desktop app on Linux

For computers with an Intel or AMD processor (x86-64). Tried on Debian 13, Ubuntu 24.04, Fedora 43 and Arch. Debian 12
is too old. It needs a Peebee or Jellyfin server at home: this is only the app that you watch with.

## What you need

A graphics driver with Vulkan, and mpv's library, which plays the films. Most desktops have the first already:

| | |
|---|---|
| Debian, Ubuntu | `sudo apt install libmpv2 mesa-vulkan-drivers` |
| Fedora | `sudo dnf install mpv-libs mesa-vulkan-drivers` |
| Arch | `sudo pacman -S mpv vulkan-icd-loader`, and `vulkan-intel` or `vulkan-radeon` |

With an Nvidia card, its own driver brings Vulkan along.

## Install

```sh
tar xzf peebee-app-0.1.0-linux-x86-64.tar.gz
cd peebee-app-0.1.0-linux-x86-64
cp -r bin lib share ~/.local/
```

It is in the menu as Peebee, perhaps only after you have signed in to the desktop again. From a terminal, it is
`~/.local/bin/peebee-native`.

**Update:** the same again with the new archive. **Remove:** delete `~/.local/bin/peebee-native`, `~/.local/bin/peebee-player`, `~/.local/lib/peebee`,
`~/.local/share/applications/peebee.desktop` and `~/.local/share/icons/hicolor/scalable/apps/peebee.svg`.

If it says `could not open a window`, the Vulkan driver is missing. `vulkaninfo --summary` shows which ones there are.
