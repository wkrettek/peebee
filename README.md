<img src="clients/icon/peebee.svg" width="128" height="128" alt="Peebee's icon: half a peanut butter and jelly sandwich, pointing right like a play button">

# Peebee

A media server and clients in [Blood](https://github.com/anomalyco/blood) that speak Jellyfin's API.

**Status:** young, and ready to be tried. The server plays films, shows and music, converts them
for devices that need it, and takes over from Jellyfin. It has a web client and a desktop app for Linux and [Apple Silicon Macs](docs/desktop-app.md#apple-silicon-macs). The desktop app works with a
Jellyfin server too.
[SPEC.md](SPEC.md) says what it must do, and `e2e/` checks it. Not affiliated with the Jellyfin project.

## Downloads

- [Nightly releases](https://github.com/wkrettek/peebee/releases?q=nightly) — Open **Assets** under the latest nightly and download the archive for your platform.
- [Latest build artifacts](https://github.com/wkrettek/peebee/actions/workflows/release.yml?query=is%3Asuccess) — Sign in to GitHub and open the newest run with **Artifacts**. Choose `linux-x86-64` or `macos-arm64` (Apple Silicon).

Use `peebee-app-<version>` for the desktop app and `peebee-<version>` for the server and web client.

## Try the server locally

Get the Linux server archive and install FFmpeg as described in [Installing](docs/installing.md).
Unpack the archive and run this from the unpacked folder.

```sh
./peebee --data ./peebee-try --web ./web --port 8099
```

Open [http://127.0.0.1:8099](http://127.0.0.1:8099) on the same computer, make your first account, and
[add a library](docs/installing.md#your-first-library). If port 8099 is in use, choose a different
port in both the command and the address. Press Ctrl+C in the terminal to stop. Run the same command
again to keep using the trial library.

## Working on it

[AGENTS.md](AGENTS.md) explains setup, how to take an issue, and the rules.
[ARCHITECTURE.md](ARCHITECTURE.md) says where things go. [SECURITY.md](SECURITY.md) says what it protects against, and what not.

[Installing](docs/installing.md) is for Linux, as a service, and [Running it in a container](docs/container.md) for Docker.
[Moving from Jellyfin](docs/moving-from-jellyfin.md) is for people who use it already.
[Updating](docs/updating.md) says how to go back to the version before.
[Watching from outside your home](docs/https.md) is about HTTPS, with Caddy or nginx.
[Plugins](docs/plugins.md) says how to put one in, and how to write one.

`./build.sh` builds the server. `build/peebee --help` says how to run it.

[The desktop app on Linux](docs/desktop-app.md) says how to install it. For one that you built yourself, with its icon and in
the menu, put `build/peebee-client` on your `PATH` and run `cp -r build/share ~/.local/`.
[Report a playback problem](docs/desktop-app.md#report-a-playback-problem) has steps for collecting useful details.

| Command | Checks |
|---|---|
| `e2e/run.sh spec` | Every behaviour has a test, and every test cites a behaviour |
| `e2e/run.sh peebee` | The server |
| `e2e/run.sh jellyfin` | The same tests against real Jellyfin, the reference |
| `e2e/run.sh web`, `e2e/run.sh native` | The clients, with the same steps for each |
| `e2e/run.sh perf` | The last measurements against their targets |

## Licence

[GPL-3.0](LICENSE).
