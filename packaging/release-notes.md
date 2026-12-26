| | |
|---|---|
| The server, for Linux | `peebee-VERSION-linux-x86-64.tar.gz`. Its `docs/installing.md` says how, and `docs/moving-from-jellyfin.md` how to take over from Jellyfin |
| The server, as a container | See `docs/container.md` |
| The desktop app, for Linux | `peebee-app-VERSION-linux-x86-64.tar.gz`. Its `README.md` says how |

Before an update, read `docs/updating.md`. Peebee copies its database before it changes it.

## What to know

- **Known faults:** a limit set for a person can be undone when several are changed quickly, so reload the page and look
  again afterwards. Firefox has a few small ones.
- **Not there yet:** adding a second person from Peebee's own apps, sorting and filtering in them, music and photos from
  Jellyfin, and pictures and descriptions that Jellyfin looked up. No live TV, no plugins.
- **Never tried on a real one:** converting on a graphics chip, and screens with HDR.

Something is wrong? [Open an issue](https://github.com/wkrettek/peebee/issues/new) with what `peebee --report` prints. It
names no films, folders or people.
