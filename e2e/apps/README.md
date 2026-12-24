# Real apps against Peebee

Our tests cover what we thought of. These find the rest. Both need `tools/setup.sh reference`.

- `node e2e/apps/web.mjs` uses Jellyfin's own web client as a person would, and lists every call that
  failed. `TARGET=jellyfin` does the same on real Jellyfin, to tell a gap from a slip in the script.
- `node e2e/apps/types.mjs` checks answers against Jellyfin's description of its API, as an app with
  strict types would. Run it with `TARGET=jellyfin` first. Jellyfin breaks its own description in 39 ways,
  so what counts is what only Peebee gets wrong.

Turn each gap into a line in SPEC.md with a test, or into an issue.
