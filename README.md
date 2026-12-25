<img src="clients/icon/peebee.svg" width="128" height="128" alt="Peebee's icon: half a peanut butter and jelly sandwich, pointing right like a play button">

# Peebee

A media server and clients in [Blood](https://github.com/anomalyco/blood) that speak Jellyfin's API.

**Status:** the server can be set up, signed in to and scanned, and lists what it found. It can't play
anything yet, and there are no clients. [SPEC.md](SPEC.md) says what it must do, and `e2e/` checks it. Not affiliated with the Jellyfin project.

## Working on it

[AGENTS.md](AGENTS.md) explains setup, how to take an issue, and the rules.
[ARCHITECTURE.md](ARCHITECTURE.md) says where things go. [SECURITY.md](SECURITY.md) says what it protects against, and what not.

[Moving from Jellyfin](docs/moving-from-jellyfin.md) is for people who use it already.
[Updating](docs/updating.md) says how to go back to the version before.

`./build.sh` builds the server. `build/peebee --help` says how to run it.

For the desktop client to have its icon and be in the menu on Linux, put `build/peebee-native` on your
`PATH` and run `cp -r build/share ~/.local/`.

| Command | Checks |
|---|---|
| `e2e/run.sh spec` | Every behaviour has a test, and every test cites a behaviour |
| `e2e/run.sh peebee` | The server |
| `e2e/run.sh jellyfin` | The same tests against real Jellyfin, the reference |
| `e2e/run.sh web`, `e2e/run.sh native` | The clients, with the same steps for each |
| `e2e/run.sh perf` | The last measurements against their targets |

## Licence

[GPL-3.0](LICENSE).
