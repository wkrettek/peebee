# How Peebee is put together

```
build.sh        builds build/peebee, build/web/ and build/peebee-native
server/         package peebee          the server
app/            package peebee.app      both clients' screens and logic, with no input or output
web/            package peebee.web      runs app/ in a browser: WebAssembly, plus a small JS host
native/         package peebee.native   runs app/ in a Linux window
e2e/  perf/     tests and measurements
```

## Server

| File | Owns |
|---|---|
| `main.blood` | options, starting and stopping |
| `api.blood` | taking requests apart, sign-in checks, handing each to its area |
| `store.blood` | the database, and the copy of it in memory |
| `auth.blood`, `users.blood` | sign-in, sessions, users, permissions |
| `scan.blood`, `probe.blood`, `names.blood` | finding files, reading their headers, names and numbers |
| `browse.blood`, `dto.blood` | lists, search, shows, images, and the JSON for them |
| `files.blood` | sending files and byte ranges |
| `hls.blood` | choosing how to play, transcoding, subtitles |
| `watch.blood` | watched, favourites, resume points, next up |

Each area has one entry point, `route`, that returns `.None` for a request that isn't its own, so two
people can work in two areas without touching the same file.

**Decisions**

- **Reads come from memory, and SQLite is the record of changes.** A database query for every answer
  can't reach half the floor. Loading at the start must stay inside PERF-1.
- **Nothing polls.** Threads wait on events. PERF-4 measures it.
- **One writer.** Blood's `sql.Db` can't be shared between threads. Background work hands its results
  to the thread that owns it. DIFF-12 depends on this.
- **ffmpeg does the media work, as a separate program.** Starting it costs about 100 ms, so don't
  start it for what can be read straight from a file's header, and start it before the player asks.
- **HTTPS is someone else's job.** Blood's TLS is unaudited. Caddy or nginx goes in front.

## Clients

`app/` turns a state and an event into a new state and a list of things to do ("fetch this", "play
that from 1:40"). The hosts do them and send back what happened. It never touches the network, a
clock or a file, so both clients behave the same and it can be tested without a window.

Video goes in a `v.surface` slot. The web host puts a `<video>` element there, and the native host
uploads frames from ffmpeg to the external texture. Posters use the same slots.

**Clients don't have to wait for the server.** Real Jellyfin can serve the web client and answer the
native one: `TARGET=jellyfin e2e/run.sh web APP-1`.

## What we learned about Blood 0.0.22

- `http.Exchange` with a `/*rest` route lets us match paths in any case, as Jellyfin does.
- `Outcome.Reply` sends a length. `Outcome.Pull` streams in chunks without one, and closes the
  connection. PLAY-1 needs the length.
- `pull` that returns `Wait` runs again only on the next turn of the loop. Use `ServerHandle.wake`
  and not a short `tick_ms`, which wakes an idle server.
- Child processes (`std.sys.IoChild`) and file handles must be consumed exactly once. To hold one in a
  list, use `Vec<Option<T>>` with `Vec.new_linear`, and swap it out to use it.
- `ui` on Linux needs Clang 19 and wgpu-native. `tools/setup.sh clients` installs both, and
  `BLOOD_CC` points at the wrapper.
- `Window.upload_external` takes BGRA frames. The browser host draws nothing for a surface: it only
  tells the page where it is.

The branch `wip-server-draft` holds a server written before the spec. It doesn't compile and gets some
behaviour wrong, but its name parsing, database layer and probe reading passed their unit tests and
are worth taking.
