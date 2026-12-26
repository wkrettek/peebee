Peebee VERSION runs a media server on Linux. Watch in a browser, in the Linux app, or with a Jellyfin client.

| What you need | What to download |
|---|---|
| Server and web client | `peebee-VERSION-linux-x86-64.tar.gz` and your system's FFmpeg. See [Installing](https://github.com/wkrettek/peebee/blob/vVERSION/docs/installing.md). |
| Server with FFmpeg in a container | `ghcr.io/wkrettek/peebee:VERSION`. The [container guide](https://github.com/wkrettek/peebee/blob/vVERSION/docs/container.md) has a Compose file. The image builds after publication. |
| Linux desktop app | `peebee-app-VERSION-linux-x86-64.tar.gz`. Follow the included `README.md`. You need Vulkan and a server. |

Download the matching `.sha256` file beside your archive. For the server, check and try it like this.

```sh
sha256sum -c peebee-VERSION-linux-x86-64.tar.gz.sha256
tar xzf peebee-VERSION-linux-x86-64.tar.gz
cd peebee-VERSION-linux-x86-64
./peebee --data ./peebee-try --web ./web --port 8099
```

Open http://127.0.0.1:8099 on that computer and make the first account. Ctrl+C stops the server.

**Already using Jellyfin?** [Try a copy first](https://github.com/wkrettek/peebee/blob/vVERSION/docs/moving-from-jellyfin.md#try-it-on-a-copy-first).
You can go back, but Jellyfin won't know what you watched in Peebee. Before updating Peebee, read
[Updating and going back](https://github.com/wkrettek/peebee/blob/vVERSION/docs/updating.md).

[Report a problem](https://github.com/wkrettek/peebee/issues/new) with the version, what you did and what happened.
For playback, include the [technical details](https://github.com/wkrettek/peebee/blob/vVERSION/docs/desktop-app.md#report-a-playback-problem).
Leave out names, paths and sign-in details.
