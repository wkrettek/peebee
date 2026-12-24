# Bloodfin

A media server and clients in [Blood](https://github.com/anomalyco/blood) that speak Jellyfin's API.

**Status:** specified and tested, not implemented. [SPEC.md](SPEC.md) says what it must do, and
`e2e/` checks it. Not affiliated with the Jellyfin project.

## Tests

| Command | Checks |
|---|---|
| `e2e/run.sh spec` | Every behaviour has a test, and every test cites a behaviour |
| `e2e/run.sh jellyfin` | The server tests against real Jellyfin, the reference |
| `e2e/run.sh bloodfin` | The same tests against Bloodfin |
| `e2e/run.sh web`, `e2e/run.sh native` | The client tests, with the same steps for each |

They need Node 22, ffmpeg with x264 and x265, and for the clients Chrome, Playwright, Xvfb and
xdotool. Each run starts its own server on a free port, with its own data, and generates its own
test films.

| Variable | Meaning |
|---|---|
| `JELLYFIN` | Path of the `jellyfin` program, 12.4 (required for `jellyfin`) |
| `JELLYFIN_FFMPEG` | An `ffmpeg` with `ffprobe` beside it, if Jellyfin can't find one |
| `PLAYWRIGHT` | Path of the Playwright package, if `playwright` isn't installed here |
| `MEDIA` | Where the test films go (default `/tmp/bloodfin-media`) |

## Licence

[GPL-3.0](LICENSE).
