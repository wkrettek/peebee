# Real apps against Peebee

Our tests cover what we thought of. These find the rest. The first two need `tools/setup.sh reference`.

- `node e2e/apps/web.mjs` uses Jellyfin's own web client as a person would, and lists every call that
  failed. `TARGET=jellyfin` does the same on real Jellyfin, to tell a gap from a slip in the script.
- `node e2e/apps/together.mjs` has two people watch together in it, and says how far apart their films are.
- `node e2e/apps/kotlin.mjs` goes through everyday tasks with the library that Jellyfin's Android apps and Findroid use
  to talk to the server.
- `node e2e/apps/shim.mjs` steers `jellyfin-mpv-shim`, a player for the computer, as a phone would.
- `node e2e/apps/types.mjs` checks answers against Jellyfin's description of its API, as an app with
  strict types would. Jellyfin breaks its own description in 39 ways,
  so what counts is what only Peebee gets wrong.

- `TARGET=peebee node e2e/apps/coverage.mjs [AREA|--missing]` counts which of Jellyfin's calls we answer at all. The
  first time it asks a real Jellyfin for the description of its API.

Turn each gap into a line in SPEC.md with a test, or into an issue.
