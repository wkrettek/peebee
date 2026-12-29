Peebee VERSION runs a media server on Linux. Watch in a browser, in the Linux app, or with a Jellyfin client.

In Peebee’s apps you can add people and set their limits, sort and filter a library, browse playlists and
collections, and change picture quality during a film. The next episode can start by itself. In the browser
you can also play an album or start with a song.

The Linux downloads below require [x86-64-v3](https://github.com/wkrettek/peebee/blob/vVERSION/docs/installing.md#what-you-need).

| What you need | What to download |
|---|---|
| Server and web client | `peebee-VERSION-linux-x86-64.tar.gz` and your system's FFmpeg. See [Installing](https://github.com/wkrettek/peebee/blob/vVERSION/docs/installing.md). |
| Server with FFmpeg in a container | `ghcr.io/wkrettek/peebee:VERSION`. The [container guide](https://github.com/wkrettek/peebee/blob/vVERSION/docs/container.md) has a Compose file. The image builds after publication. |
| Linux desktop app | `peebee-app-VERSION-linux-x86-64.tar.gz`. Follow the included `README.md`. You need Vulkan and a server. |
| Apple Silicon Macs | `peebee-app-VERSION-macos-arm64.tar.gz` for the app or `peebee-VERSION-macos-arm64.tar.gz` for the server and web client. See the included `README.md`. |

Download the matching `.sha256` file beside your archive. For the server, check and try it like this.

```sh
sha256sum -c peebee-VERSION-linux-x86-64.tar.gz.sha256
tar xzf peebee-VERSION-linux-x86-64.tar.gz
cd peebee-VERSION-linux-x86-64
./peebee --data ./peebee-try --web ./web --port 8099
```

Open http://127.0.0.1:8099 on that computer. For a fresh start, make the first account. Ctrl+C stops the server.

**Already using Jellyfin?** [Try a copy first](https://github.com/wkrettek/peebee/blob/vVERSION/docs/moving-from-jellyfin.md#try-it-on-a-copy-first).
You can go back, but Jellyfin won't know what you watched in Peebee.

Before an update, read [Updating](https://github.com/wkrettek/peebee/blob/vVERSION/docs/updating.md).
Peebee copies its database before it changes it.

## What to know

- Moving over brings film, show, mixed and music libraries. See [what comes along](https://github.com/wkrettek/peebee/blob/vVERSION/docs/moving-from-jellyfin.md#what-comes-along-and-what-doesnt)
  before switching. Photos and live TV stay behind.
- Peebee runs [Lua plugins](https://github.com/wkrettek/peebee/blob/vVERSION/docs/plugins.md). None are enabled
  by default. Jellyfin’s own plugins won’t run here.
- Hardware conversion and HDR screens still need testing on real devices.

Choose [Give feedback](https://github.com/wkrettek/peebee/blob/vVERSION/docs/reporting-faults.md) in Settings or press **F8**,
or [open an issue](https://github.com/wkrettek/peebee/issues/new) with what `peebee --report` prints.
It names no films, folders or people.
