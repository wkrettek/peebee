#!/bin/sh
# Prepares a fresh Ubuntu 24.04 x86-64 machine. Safe to run again: it skips what is already there.
#   tools/setup.sh                 what every ticket needs: Blood, ffmpeg, Node
#   tools/setup.sh blood           only Blood, for checks and unit tests
#   tools/setup.sh reference       also real Jellyfin, to compare with
#   tools/setup.sh clients         also Chrome's driver, a virtual display and the graphics libraries
#   tools/setup.sh firefox         also the Firefox that Playwright drives, after "clients"
#   tools/setup.sh mac             Apple Silicon desktop client
#   tools/setup.sh ios             on a Mac with Xcode instead: Blood and what the iPhone app needs
# Then load the settings it prints:  . "${PEEBEE_TOOLS:-$HOME/.peebee}/env"
set -eu
tools="${PEEBEE_TOOLS:-$HOME/.peebee}"
mkdir -p "$tools/dl"
[ "$(id -u)" = 0 ] && sudo='' || sudo=sudo
# Refuses a push straight to main.
git -C "$(dirname "$0")/.." config core.hooksPath .githooks

if ! command -v sha256sum >/dev/null; then sha256sum() { shasum -a 256 "$@"; }; fi
pinned() { [ -f "$2" ] && [ "$(sha256sum < "$2" | cut -d" " -f1)" = "$1" ]; }
fetch() { # URL SHA256 FILE: downloads once, and refuses anything but the pinned file
  if ! pinned "$2" "$tools/dl/$3"; then
    echo "downloading $3"
    curl -fsSL --retry 3 -o "$tools/dl/$3.part" "$1"
    pinned "$2" "$tools/dl/$3.part" || { echo "setup: $3 is not the file we pinned" >&2; rm -f "$tools/dl/$3.part"; exit 1; }
    mv "$tools/dl/$3.part" "$tools/dl/$3"
  fi
}
install_packages() {
  if [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ -n "${PEEBEE_CI:-}" ]; then
    # These VMs are discarded after one job. Skip per-file syncs and the service restart scan.
    $sudo env DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1 apt-get install -y -q \
      -o Dpkg::Options::=--force-unsafe-io "$@"
  else
    $sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null
  fi
}
update_packages() {
  echo "updating package lists"
  # A package server that takes the connection and says nothing would hold it up for half an hour.
  quick='-o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 -o Acquire::Retries=4'
  if [ -n "${PEEBEE_CI:-}" ]; then
    quick="--no-install-recommends -o Acquire::http::Timeout=8 -o Acquire::https::Timeout=8 -o Acquire::Retries=2"
    # All CI packages come from Ubuntu. Skip the runner's third-party repositories.
    if [ -s /etc/apt/sources.list.d/ubuntu.sources ]; then
      quick="$quick -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources -o Dir::Etc::sourceparts=-"
    fi
  fi
  # shellcheck disable=SC2086
  $sudo apt-get update -qq $quick
}
packages() {
  missing='' repair=''
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || missing="$missing $p"; done
  [ -z "$missing" ] && return
  if [ "${PEEBEE_CI:-}" = packages ] || [ "${PEEBEE_CI:-}:${FETCH_BUILD_DEBS:-}" = build:true ]; then
    : "${RUNNER_TEMP:?}"
    update_packages
    # A failed cache restore may leave a partial archive.
    rm -f "$RUNNER_TEMP"/packages/*.deb "$RUNNER_TEMP"/packages/partial/*
    mkdir -p "$RUNNER_TEMP/packages/partial"
    # shellcheck disable=SC2086
    $sudo apt-get install -y -qq $quick --download-only -o "Dir::Cache::archives=$RUNNER_TEMP/packages" $missing
    [ "$PEEBEE_CI" = packages ] && return
  fi
  if [ -n "${PEEBEE_CI:-}" ] && [ -n "${RUNNER_TEMP:-}" ] && [ -d "$RUNNER_TEMP/packages" ]; then
    # APT already resolved dependencies. Keep it as a fallback for different runner images.
    if [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ]; then
      # shellcheck disable=SC2086
      if $sudo env DEBIAN_FRONTEND=noninteractive dpkg --force-unsafe-io -G --install \
        "$RUNNER_TEMP"/packages/*.deb && dpkg -s $missing >/dev/null; then
        if [ "${FETCH_BUILD_DEBS:-}" = true ]; then echo 'cache_debs=true' >> "$GITHUB_OUTPUT"; fi
        return
      fi
      # dpkg may have unpacked packages before a dependency failed.
      repair="--fix-broken --no-remove"
    fi
    # APT otherwise prefers the runner's mirrors even for the same version of a local package.
    : > "$RUNNER_TEMP/packages.list"
    # shellcheck disable=SC2086
    install_packages $repair --no-install-recommends -o "Dir::Etc::sourcelist=$RUNNER_TEMP/packages.list" \
      -o Dir::Etc::sourceparts=- "$RUNNER_TEMP"/packages/*.deb $missing && return
    echo "runner packages differ, fetching from Ubuntu"
  fi
  update_packages
  echo "installing$missing"
  # shellcheck disable=SC2086
  install_packages $repair $quick $missing
}
blood() {
  v=0.0.22 dir="$HOME/.blood/toolchains/v0.0.22"
  [ -x "$dir/blood" ] && return
  fetch "https://github.com/anomalyco/blood/releases/download/v$v/blood-$v-linux-x86_64.tar.gz" f2189452575967f00d754e8a9c67dc6a915f9d8e8110b65514dcf52547e20b7b "blood-$v.tar.gz"
  rm -rf "$dir.new" "$dir"
  mkdir -p "$dir.new" "$HOME/.blood/bin"
  tar -xzf "$tools/dl/blood-$v.tar.gz" -C "$dir.new"
  mv "$dir.new" "$dir"
  ln -sfn "toolchains/v$v" "$HOME/.blood/default"
  ln -sfn ../default/blood "$HOME/.blood/bin/blood"
}
reference() {
  fetch https://repo.jellyfin.org/files/server/linux/stable/v12.4/amd64/jellyfin_12.4-amd64.tar.xz 29831bfda5699018d1d3058085c6b837fb31da34b5eab3c98259aa12da80375f jellyfin-12.4.tar.xz
  [ -x "$tools/jellyfin/jellyfin/jellyfin" ] && return
  mkdir -p "$tools/jellyfin"
  tar -xJf "$tools/dl/jellyfin-12.4.tar.xz" -C "$tools/jellyfin"
}
# Blood's own UI library, copied into the clients' workspace from the commit that is 0.0.22.
ui_library() {
  commit=0d07ddcf89721ce27cff19f8a346029fc0f28937 src="$tools/blood-src" to="$(cd "$(dirname "$0")/.." && pwd)/clients/pkg"
  [ "$(cat "$to/.commit" 2>/dev/null)" = "$commit" ] && return
  if [ "$(git -C "$src" rev-parse HEAD 2>/dev/null)" != "$commit" ]; then
    echo "downloading Blood's UI library"
    rm -rf "$src"; git init -q --object-format=sha1 "$src"
    git -C "$src" remote add origin https://github.com/anomalyco/blood
    git -C "$src" config core.sparseCheckout true
    printf '/LICENSE\n/pkg/abi/\n/pkg/ui/\n/pkg/verify/\n' > "$src/.git/info/sparse-checkout"
    git -C "$src" fetch -q --depth 1 --filter=blob:none origin "$commit"
    git -C "$src" checkout -q "$commit"
  fi
  rm -rf "$to"; mkdir -p "$to"
  cp -r "$src/pkg/." "$to/"; cp "$src/LICENSE" "$to/LICENSE"
  echo "$commit" > "$to/.commit"
}
# One update and one install, also when setting up both the server and the clients.
linux_packages() {
  case "${PEEBEE_CI:-}" in
    build) packages curl unzip xz-utils clang-19 lld-19 gcc nasm meson ninja-build pkg-config esbuild \
      libvulkan-dev libwayland-dev wayland-protocols libxkbcommon-dev libxkbcommon-x11-dev \
      libxcb1-dev libxcb-cursor-dev libxcb-icccm4-dev libxcb-image0-dev libxcb-keysyms1-dev libxcb-randr0-dev \
      libxcb-render-util0-dev libxcb-sync-dev libxcb-xfixes0-dev libxcb-xinput-dev libxcb-xkb-dev \
      libx11-xcb-dev libfreetype-dev libharfbuzz-dev libfontconfig-dev libva-dev libdrm-dev; return ;;
    packages|clients|player|sound|film|source)
      packages ffmpeg pulseaudio pulseaudio-utils libasound2-plugins xvfb xdotool openbox dbus playerctl \
      libvulkan1 libwayland-client0 mesa-vulkan-drivers libxkbcommon-x11-0 libxcb-cursor0 libxcb-icccm4 libxcb-image0 libxcb-keysyms1-dev \
      libxcb-randr0 libxcb-render-util0 libxcb-xkb1 libxcb-damage0-dev libxcb-shm0-dev libxcb-xtest0-dev \
      libx11-dev fonts-dejavu-core; return ;;
    peebee) packages ffmpeg; return ;;
  esac
  case " $* " in
    " blood ") command -v clang >/dev/null || packages curl clang gcc; return ;;
    *" clients "*)
      set -- pulseaudio pulseaudio-utils libasound2-plugins pipewire pipewire-pulse wireplumber xvfb xdotool \
        openbox dbus playerctl unzip patchelf clang-19 lld-19 nasm meson ninja-build pkg-config \
        mesa-vulkan-drivers libvulkan-dev libwayland-dev wayland-protocols libxkbcommon-dev libxkbcommon-x11-dev \
        libxcb1-dev libxcb-cursor-dev libxcb-icccm4-dev libxcb-image0-dev libxcb-keysyms1-dev libxcb-randr0-dev \
        libxcb-render-util0-dev libxcb-sync-dev libxcb-xfixes0-dev libxcb-xinput-dev libxcb-xkb-dev \
        libxcb-damage0-dev libxcb-shm0-dev libxcb-xtest0-dev mpv libx11-xcb-dev libfreetype-dev libharfbuzz-dev \
        libfontconfig-dev fonts-dejavu-core esbuild libva-dev libdrm-dev ;;
    *) set -- ;;
  esac
  packages ffmpeg curl xz-utils clang gcc wrk "$@"
}
clients() {
  wgpu_sha=cf614af80f23c6364a13f6569e7ae4ca7367ebf6062e3d3d6e80e205264636b4
  fetch https://github.com/gfx-rs/wgpu-native/releases/download/v29.0.0.0/wgpu-linux-x86_64-release.zip "$wgpu_sha" wgpu-29.zip
  case "${PEEBEE_CI:-}" in clients|player|sound|film|source) ;; *) ui_library ;; esac
  if [ "${PEEBEE_CI:-clients}" = clients ]; then
    command -v google-chrome >/dev/null || [ -d "$tools/node/node_modules/playwright" ] || echo "note: Chrome is missing. If the client tests can't start a browser, run: cd $tools/node && npx playwright install chrome"
    node -e "require('playwright')" 2>/dev/null || [ -d "$(npm root -g)/playwright" ] || [ -d "$tools/node/node_modules/playwright" ] || npm install --silent --prefix "$tools/node" playwright
  fi
  if [ -n "$packages_pid" ]; then
    trap - EXIT
    wait "$packages_pid"
  fi
  # In /usr/local, because Blood lets a downloaded package use only its own headers and the system's.
  if [ "$(cat "$tools/wgpu/.sha256" 2>/dev/null)" != "$wgpu_sha" ] || \
     ! cmp -s "$tools/wgpu/lib/libwgpu_native.so" /usr/local/lib/libwgpu_native.so 2>/dev/null || \
     [ ! -f /usr/local/include/webgpu/webgpu.h ] || [ ! -f /usr/local/include/webgpu/wgpu.h ]; then
    rm -rf "$tools/wgpu"
    unzip -qo "$tools/dl/wgpu-29.zip" -d "$tools/wgpu"
    echo "$wgpu_sha" > "$tools/wgpu/.sha256"
    $sudo mkdir -p /usr/local/include/webgpu /usr/local/lib
    $sudo cp "$tools/wgpu/include/webgpu/webgpu.h" "$tools/wgpu/include/webgpu/wgpu.h" /usr/local/include/webgpu/
    $sudo cp "$tools/wgpu/lib/libwgpu_native.so" /usr/local/lib/
    $sudo ldconfig
  fi
}

firefox() {
  for d in "$tools/node/node_modules/playwright" "$(npm root -g)/playwright"; do [ -d "$d" ] && { node "$d/cli.js" install firefox >/dev/null; return; }; done
  echo 'setup: Firefox needs "clients" first' >&2; exit 2
}

if [ "$(uname)" = Darwin ]; then
  case "$*" in
    ios) target=ios; command -v xcodegen >/dev/null || brew install xcodegen ;;
    mac|clients)
      target=mac
      [ "$(uname -m)" = arm64 ] || { echo 'setup: the desktop app needs Apple Silicon' >&2; exit 2; }
      for tool in meson ninja pkg-config xz; do command -v "$tool" >/dev/null || brew install "$tool"; done ;;
    *) echo 'usage: tools/setup.sh mac | ios' >&2; exit 2 ;;
  esac
  dir="$HOME/.blood/toolchains/v0.0.22"
  if [ ! -x "$dir/blood" ]; then
    fetch https://github.com/anomalyco/blood/releases/download/v0.0.22/blood-0.0.22-macos-arm64.tar.gz c25990eff1787df0a1be04a66173f5f46c32d0c9c90766ec3b28a70d6f17d5c4 blood-0.0.22-mac.tar.gz
    rm -rf "$dir"; mkdir -p "$dir" "$HOME/.blood/bin"; tar -xzf "$tools/dl/blood-0.0.22-mac.tar.gz" -C "$dir"
    ln -sfn toolchains/v0.0.22 "$HOME/.blood/default"; ln -sfn ../default/blood "$HOME/.blood/bin/blood"
  fi
  ui_library
  echo "export PATH=\"$HOME/.blood/bin:\$PATH\"" > "$tools/env"
  echo "ready. Now run:  . $tools/env && clients/build.sh $target"
  exit 0
fi
if [ "${PEEBEE_CI:-}" = packages ]; then linux_packages "$@"; exit 0; fi
packages_pid=''
# Hosted runners can fetch the tools during apt. Wait for apt before installing wgpu and running ldconfig.
if [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] && [ -n "${PEEBEE_CI:-}" ] && [ "$#" = 1 ] && [ "$1" = clients ]; then
  linux_packages "$@" &
  packages_pid=$!
  trap 'wait "$packages_pid" || :' EXIT
else
  linux_packages "$@"
fi
if [ "$*" != blood ]; then
  command -v node >/dev/null || { echo 'setup: install Node 22 first' >&2; exit 1; }
fi
case "${PEEBEE_CI:-}" in peebee|clients|player|sound|film|source) ;; *) blood; "$HOME/.blood/bin/blood" --version ;; esac
for what in "$@"; do
  case "$what" in blood) ;; reference) reference ;; clients) clients ;; firefox) firefox ;; *) echo "setup: unknown part $what" >&2; exit 2 ;; esac
done
# Jellyfin wants ffprobe beside ffmpeg.
if [ -x /usr/bin/ffmpeg ] && [ -x /usr/bin/ffprobe ]; then
  mkdir -p "$tools/ff"; ln -sf /usr/bin/ffmpeg /usr/bin/ffprobe "$tools/ff/"
fi
pw=''; for d in "$tools/node/node_modules/playwright" "$(npm root -g 2>/dev/null)/playwright"; do [ -d "$d" ] && pw="$d" && break; done
{
  echo "export PATH=\"$HOME/.blood/bin:\$PATH\""
  echo "export JELLYFIN=\"$tools/jellyfin/jellyfin/jellyfin\" JELLYFIN_FFMPEG=\"$tools/ff/ffmpeg\""
  echo "export MEDIA=\"$tools/media\""
  if [ -n "$pw" ]; then echo "export PLAYWRIGHT=\"$pw\""; fi
  if [ -f /usr/local/lib/libwgpu_native.so ]; then
    if command -v clang-19 >/dev/null; then echo "export BLOOD_CC=clang-19"; fi
    echo "export VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.json"
  fi
} > "$tools/env"
echo "ready. Now run:  . $tools/env"
