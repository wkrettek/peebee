# Peebee

A media server and clients in [Blood](https://github.com/anomalyco/blood) that speak Jellyfin's API.

**Status:** specified and tested, not implemented. [SPEC.md](SPEC.md) says what it must do, and
`e2e/` checks it. Not affiliated with the Jellyfin project.

## Working on it

[AGENTS.md](AGENTS.md) explains setup, how to take an issue, and the rules.
[ARCHITECTURE.md](ARCHITECTURE.md) says where things go.

| Command | Checks |
|---|---|
| `e2e/run.sh spec` | Every behaviour has a test, and every test cites a behaviour |
| `e2e/run.sh peebee` | The server |
| `e2e/run.sh jellyfin` | The same tests against real Jellyfin, the reference |
| `e2e/run.sh web`, `e2e/run.sh native` | The clients, with the same steps for each |
| `e2e/run.sh perf` | The last measurements against their targets |

## Licence

[GPL-3.0](LICENSE).
