# How Peebee is put together

**The core of the design: match Jellyfin, and keep it simple.** Jellyfin's behaviour decides what is built, and the
simplest way that does it decides how. Where we differ on purpose, SPEC.md has a DIFF row that says why.
Inside, whatever makes it faster is welcome if Jellyfin's apps notice nothing but the speed.

```
build.sh           builds everything into build/: peebee, web/ and peebee-client
server/            package peebee          the server
clients/app/       package peebee.app      both clients' screens and logic, with no input or output
clients/web/       package peebee.web      runs app/ in a browser: WebAssembly, plus a small JS host
clients/native/    package peebee.native   runs app/ in a Linux or macOS window
clients/pkg/       Blood's own UI library, put there by tools/setup.sh and not committed
packaging/         the installer and the service for Linux. `tools/archive.sh` puts them in the archive, `tools/try-install.sh` tries it.
                   The container image: `tools/image.sh` builds it, `tools/try-image.sh` tries it.
                   The desktop app: `tools/archive-app.sh`, `tools/try-app.sh`. `.github/workflows/release.yml` does all of it for a tag
e2e/  perf/        tests and measurements
```

## Server

| File | Owns |
|---|---|
| `main.blood` | options, threads, starting and stopping |
| `api.blood` | taking requests apart, sign-in checks, handing each to its area |
| `store.blood` | the database, the copy of it in memory, and the types both use |
| `json.blood` | writing JSON |
| `system.blood` | what the server says about itself |
| `devices.blood` | who is signed in on what, when they were last here, and what they play |
| `scripts.blood` | API keys, and what someone who has one may ask for |
| `quick.blood` | Quick Connect: signing in with a code that somebody else confirms |
| `activity.blood` | what happened: who signed in, who watched what |
| `log.blood` | the log, which also goes to a file for each day |
| `tasks.blood` | the scan of all libraries, as the task that the dashboard shows |
| `settings.blood` | the settings that Jellyfin's dashboard shows and saves |
| `languages.blood` | the languages and countries to choose from |
| `guard.blood` | who may have a password checked, and when: see "Guessing" in SPEC.md |
| `port.blood` | which port to listen on, when others are there too |
| `found.blood` | answering apps that look for servers on the network |
| `auth.blood`, `users.blood` | setup, sign-in, sessions, users, permissions |
| `fragment.blood` | putting each piece of a repacked stream at its right time |
| `copies.blood` | copies of the database: one a day, which the thread that looks through folders reads through, and one before a new version changes its layout |
| `rights.blood` | what each user may see and do. `admit` in `api.blood` asks it about everything a request names, and `State` keeps what is hidden from whom |
| `move_in.blood` | reading what Jellyfin leaves: libraries, users, and what they watched |
| `scan.blood`, `probe.blood` | finding files, reading their headers |
| `music.blood` | tags on songs and what they tell us about an album |
| `stumble.blood` | leaving out a file that ends the server each time it is looked at |
| `backup.blood` | backups from the dashboard, and ending the server or beginning anew in the same process |
| `steer.blood` | one app tells another what to do |
| `report.blood` | `--report`, what helps to find a fault. Only words listed in it get out of the log, so a new sentence there belongs in its list |
| `talk.blood` | our own protocol for our own apps: the switch, and who is told |
| `tell.blood` | reports that people send from their app, as tickets on GitHub, and the token for that |
| `beside.blood` | subtitle files next to a film: which film, which language, which letters |
| `art.blood` | backdrops, logos and other pictures beside films, by their names |
| `notice.blood` | noticing files that come, change and go |
| `memory.blood` | how the C library hands out memory |
| `environment.blood` | the computer's folders, for choosing one |
| `names.blood`, `fold.blood` | names, numbers and versions, and comparing names without accents |
| `browse.blood`, `dto.blood` | lists, search, shows, images, and the JSON for them |
| `lists.blood` | playlists and collections |
| `edits.blood` | what an administrator changed about a film or a show, and ratings by age |
| `pictures.blood` | posters in the size that an app asks for, and pictures from films: making them once and keeping them |
| `previews.blood` | sheets of small pictures for seeking |
| `ready.blood` | what is made once and used for many answers: lists by kind, names to search, each item's JSON |
| `serve.blood` | the connections: the loop, deadlines, and having the kernel send files |
| `far.blood` | reading files on network drives, which may hang, and looking for keyframes on any drive |
| `files.blood` | which file to send and which part, and the web client's files |
| `tracks.blood` | the JSON for a file and its tracks |
| `first.blood` | which sound and subtitle a film starts with, by the viewer's settings and last choice |
| `pick.blood` | choosing how a device plays a file |
| `hls.blood` | what apps ask about playing: the choice, playlists, pieces, subtitles |
| `media.blood` | running ffmpeg: pieces, pausing, clearing up, taking subtitles out |
| `look.blood` | not part of the server: says what we read from a film, a picture or a subtitle, for `e2e/run.sh files` |
| `light.blood` | the colours of HDR films on ordinary screens |
| `keys.blood` | where a film can be cut, from the index in MP4 and Matroska, and where to begin reading a recording |
| `cues.blood` | subtitles as WebVTT, SRT and Jellyfin's own list |
| `apps.blood` | what existing apps ask for besides films: their settings, a speed test, older addresses |
| `live.blood` | telling open apps what changed, over their WebSockets |
| `together.blood` | watching together: groups, and when everyone starts, stops or jumps |
| `watch.blood` | watched, favourites, resume points, next up |
| `plugins.blood` | small programs in Lua that others wrote: what each may do, telling them what happened, and what they can ask for |

Each area has one entry point, `route`, that returns `.None` for a request that isn't its own, so two
people can work in two areas without touching the same file. Each also has its own namespace, such as
`peebee.scan`, so two areas can use the same name for a helper. What they share is in `peebee`.

**A request** arrives as an `Ask`. Its `route` is the method and path in lower case, with `*` for each
ID and `#` for each number, so an area matches `"GET items/*"` and finds the ID in `a.ids[0]`.

**An `Answer`** is a `Reply` with its bytes, or a `File` to send. `serve.blood` opens the file after the
state is free again, so a slow disk holds up nobody else's lookup.

**A `route`** is given the `Ask`, the raw request if it needs the body, and `State`. It returns the
answer, `.None` for "not mine", or fails `Refuse { status }`. `J` writes the JSON.

**To read,** use `State`: `st.items`, `st.item(id)`, `st.user(id)`. Never query the database for an answer.
**To change something,** add a function to `State` in `store.blood` that writes to the database first and
to memory second, so a failed write changes neither. On another thread, push to `State.late` instead.
The one exception is a resume point while something plays: `move_position` keeps it in memory for up to
30 s, so that players reporting every few seconds don't mean a disk write each time.

**IDs** come from `State.secret`, so nobody can work one out from a path (DIFF-13). There is no other way
to derive one.

**Nothing is open by accident.** `api.blood` refuses a request without a sign-in before any area sees
it, unless its route is in `OPEN`. Add a route there only if SPEC.md says it needs no sign-in.

**Threads.** One thread answers requests and owns both the database and the changes to `State`. A
second works out password hashes, which take 0.1 s, and a third scans. They hold `State` only for
moments, leave what they made in `State.late`, and wake the first, which saves it. Ask for a scan by
setting `scan_wanted`.

The other threads only exist while they have work. `serve_all` in `main.blood` starts them when
something is asked of them and ends them when `errands` is back to 0, because a server that waits beside
them wakes every second (see below). To give another thread work, count it with `started` first, and
have the thread call `finished` when its result is where the first one will look.

**Files that are somewhere else.** Reading from a network drive that is gone waits for minutes, and there is
no way to ask first. So the first thread never touches what is on one: `Drives` in `far.blood` knows from the
list of mounts and by following links whether a path leads there. A few helpers for each such drive read the
file in pieces, and the loop sends them from memory. FUSE counts as somewhere else, also `mergerfs` over disks
in the same computer, because nobody can tell what is behind it. Files on the computer's own disks go straight
from the disk to the network. Only for looking for a keyframe in a recording have they helpers too. An answer that needs to look into a library's folder belongs on another thread too.

**Live updates.** A WebSocket is one more connection in the loop of `serve.blood`, without a thread or a
timer of its own. `State.changed` notes what changed for users who have one open. The request that did
it wakes the loop, which has `live.blood` write the message once and sends it to each of their sockets.

**Streams.** `hls.blood` turns a request into an `Order`, and `media.blood` answers it with
`Answer.Later`. That thread sleeps on one channel. ffmpeg says on its output when a piece is finished,
and one of six `listen` threads passes that on, so nobody looks to see whether a file is there yet.

- **Copy first.** A picture is encoded only if the device can't decode it, it is over the limit, or the
  file has no index to say where it can be cut.
- **AV1, HEVC and VP9 are copied into pieces of MP4** (`Recipe.mp4`), because MPEG-TS can't carry them. ffmpeg puts
  the same head in front of each piece. `Order.Head` answers with it once, and `Sending.skip` leaves it out of the
  rest. If such a film can't be cut, it is encoded into MPEG-TS after all, which only `media.blood` knows. So
  that writes the master list as well.
- **A piece is always at the same place,** whichever ffmpeg made it. Each one starts counting at its own
  first piece, and `-output_ts_offset` moves it to where that belongs. So a seek just starts another.
- **A graphics chip converts films if the settings name one** (`Stream.chip`), including drawn-in picture subtitles
  (`overlay_vaapi`) and HDR films (trying Vulkan `libplacebo` first, then VA-API with software HDR colours if Vulkan
  fails, remembering a Vulkan failure for later HDR streams). It is never asked beforehand whether it can: when its
  ffmpeg fails or hangs, the stream steps down or goes on in software from the piece that was missing (`leave_chip`).
- **Six ffmpegs run at most.** Whoever runs out of film soonest gets the next (`next_in_line`), and nobody is refused. That is
  reckoned from what a viewer got since they started or jumped, and how long ago that was (`Stream.left`). An ffmpeg
  only makes room if its viewer has film for 4 s longer than who waits, or if it has done enough (`Media.spare`).
- **ffmpeg starts when an app asks how to play,** which hides most of its start. It is paused two pieces
  in until the app asks for one, and 20 pieces ahead of the viewer after that.
- **A stream's address says all about it.** After a restart, or a long pause, it is made again.

**Pictures.** An app that asks for a size gets `Answer.Picture`, unless `State.pictures` knows that it is made
already. Two small worker pools (`pictures.run_pool`) handle them: fast poster resizes with Blood's `image` package on
`sizes`, and slower `ffmpeg` stills and trickplay sheets on `sheets`, so browsing never stalls behind video extraction.
They are files under `pictures` in the data folder, one folder for each item, with at most 24 in it. Posters need no
sign-in, so without a limit anyone could fill the disk.

A film without a picture has `Item.still`. The `sheets` pool has ffmpeg take one from the file when an app first asks,
and never the scan, which can't wait for thousands; `header.may_have_cover` skips the cover-probe ffmpeg when an MP4 or
Matroska header proves there is no embedded artwork. `poster` must not name a film, or a request without a sign-in could
be answered with all of it.

An uploaded picture is a file under `uploads` in the data folder, and a row in the table of that name says so.
`State.dress` puts it on the item each time a scan saves one. A row without a kind means that the item shall
have no picture. Nothing in a library's folders is ever changed (DIFF-764).

Previews for seeking are worked out from a film's length and shape, so every film has them without any work.
A sheet of 100 is made when an app asks for it, on a second thread, so that posters don't wait for it.

**Decisions**

- **Reads come from memory, and SQLite is the record of changes.** A database query for every answer
  can't reach half the floor. Loading at the start must stay inside PERF-1.
- **The connection loop is ours** (`serve.blood`). Blood's HTTP server sends a reply from memory, or a
  stream without a length. A film needs its length and `sendfile`. We still use its request parser.
- **Five C functions are allowed:** three for `notice.blood`, `mallopt` in `memory.blood`, which has all threads share one area of memory, and `send` in `serve.blood`, because only it can say that more is coming.
  Without that, 50 viewers get half the speed. `package.blood` names them, and Blood refuses any other.
- **An item's JSON is made once,** and only `UserData` is worked out for each answer. So `make` in
  `dto.blood` may use nothing but `State.items` and the server's ID. `State.arrange` throws it all away
  whenever the items change.
- **Answers leave together.** The loop in `serve.blood` works out up to 16 before it sends any, because each
  send wakes the other side, and that can cost more than the answer.
- **Changed files are told by the system** (`inotify`), and only the film, show or letter that changed is
  looked at. A full scan runs when the server starts, when a drive is mounted, and every 12 hours, or every
  hour with a network drive, which can't tell us about changes.
- **Nothing polls.** Threads wait on events. PERF-4 measures it.
- **`State.items` is always in name order.** A list by name is a walk, not a sort.
- **A list in another order is only sorted as far as it is shown.** `rank` in `browse.blood` works out once what each
  item is sorted by, and drops those that come too late.
- **A scan is saved for 10 ms at a time,** and requests are answered in between, because the first one of a very
  large library takes seconds. `State.items` changes once, when all of it is saved. A change that must not be
  overtaken by the rest calls `finish_saving` first. `perf/big.mjs` measures a small and a very large library.
- **What a list needs is worked out when a scan is saved:** names folded for search and sorting, and how
  many episodes a show has. If you change the `items` table, raise `SHAPE` in `store.blood`. The table is
  then emptied and scanned again at the next start.
- **One writer.** Blood's `sql.Db` can't be shared between threads. Background work hands its results
  to the thread that owns it. DIFF-12 depends on this.
- **ffmpeg does the media work, as a separate program.** Starting it costs about 100 ms, so don't
  start it for what can be read straight from a file's header, and start it before the player asks.
- **HTTPS is someone else's job.** Blood's TLS is unaudited. Caddy or nginx goes in front.

## Clients

The clients are a separate workspace. Run `blood` from `clients/`, and build with
`clients/build.sh web` or `native`.

| File in `clients/app/` | Owns |
|---|---|
| `app.blood` | the state, messages, requests and what each answer changes |
| `draw.blood` | the page around each screen and the sign-in screen |
| `buttons.blood`, `rows.blood` | buttons and their layout, list rows, switches and empty screens |
| `home.blood` | Continue watching, Recently added and Everything |
| `settings.blood` | account and server settings |
| `people.blood`, `add_person.blood`, `remove_person.blood`, `password.blood` | users, permissions and passwords |
| `plugins.blood` | installed plugins and their switches |
| `report.blood` | feedback and its delivery status |
| `choices.blood` | sorting a library, and showing only part of it |
| `find.blood` | finding the server, and making sure that the saved sign-in only goes to its own |
| `news.blood` | when to listen for what is new, and when the page looks again |
| `secret.blood` | the password box |
| `tree.blood` | what is on the screen, for screen readers and the tests |
| `told.blood` | reads what a host says as JSON, in far less code than `std.Json` makes |
| `item.blood` | films, shows and episodes, the lists they come in, and changes to them |
| `setup.blood` | the first account, and adding a library |
| `browse.blood` | libraries, search, posters and keyboard navigation |
| `detail.blood`, `page.blood` | films, shows, seasons and episodes |
| `lists.blood` | playlists and collections |
| `player.blood` | playback, subtitles, seeking and stream choices |
| `symbols.blood` | player icons, labels and hover hints |

| File in `clients/native/` | Owns |
|---|---|
| `main.blood` | the options, the window and its loop |
| `net.blood` | requests, made on four other threads that wake the window when an answer is in, and looking for servers |
| `news.blood` (native) | the socket by which a server says what is new, on a thread of its own |
| `poster.blood` | fetching pictures and making them the right size |
| `keep.blood` | the saved sign-in and device id, in `~/.config/peebee`, readable by this user only |
| `film.blood` | the player in the window: what the core decides, the helper decodes and the screen shows, by the film's clock |
| `sound.blood` | handing its sound to `clients/sound`, and keeping the pictures with it |
| `pace.blood` | which refresh of the screen each picture goes to |
| `source.blood` | fetching a film's bytes for it, in blocks, as they arrive |

`clients/film/` is **the player's core**. The app fetches the film into shared memory. On macOS the signed bundle includes a separate sandboxed `peebee-film` helper. On Linux a single minimal C decoder ELF
(`helper.c` + `va_shim.c`, built once with FFmpeg and dav1d by `build.sh` and embedded inside `peebee-client` via `decoder_embed.c`)
only decodes: it runs as a separate child process via sealed `memfd_create` + `posix_spawn("/proc/<pid>/fd/<fd>")` (with `execveat`
fallback if `/proc` is unavailable, and an atomic `0500` byte-verified cache file if `vm.memfd_noexec=2` or a confined LSM blocks memfd
execution), with no GUI/Vulkan libraries, no network, no files and no sign-in token.
They talk in messages of 128 bytes over a socket, as `film.h` says. `core.blood` decides (which block goes where, which picture counts,
when a decoder has to go) and touches no file, clock or socket. `message.blood` holds every field of a message against its limits
before anyone counts with it, because a damaged film can take the decoder over. `joint.c` owns the shared memory and starts and stops the
decoder. `clients/tryout/` makes random jumps with all of it but without a window, and looks at every picture:
`e2e/run.sh film`. On Linux, unless somebody chose the processor, the app passes `--chip`, which first applies Landlock (`confine_chip_landlock`, blocking `$HOME` while single-threaded so driver-created threads inherit it), `dlopen`s `libva`/`libdrm` via `va_shim.c`,
and applies the driver seccomp filter (`confine_chip` with `TSYNC`). `--check-chip` runs under the same Landlock + seccomp sandbox. If `libva` is missing or the driver crashes/hangs, the app respawns the CPU-only
decoder under the strict allowlist sandbox (`confine_film`) until the app starts again. With `PEEBEE_TRACE=1` the app says when each step of a jump happens.

`clients/icon/` has the icon. `peebee.svg` is the one to draw in. `favicon.svg` has fewer, thicker layers,
because the full one blurs at 16 pixels. The PNGs, and the one in `clients/ios/host/Assets.xcassets`, are
made from them with square corners where the system rounds them itself. A Linux window can't bring its own
icon, so `native/peebee.desktop` names it: Wayland matches that file's name and X11 its `StartupWMClass`.

| File in `clients/ios/` | Owns |
|---|---|
| `frame.blood` | what Swift calls: events, typed text, and the app's jobs |
| `host/Host.swift` | requests and image uploads to Blood’s Metal renderer |
| `host/Film.swift` | the film, with `AVPlayer`, under the page |
| `host/Keep.swift` | the saved sign-in, in the Keychain of this device only |
| `host/shim.h` | callbacks from Blood’s `BloodViewController` in `../film/ui.patch` |

It needs a Mac: `tools/setup.sh ios`, `clients/build.sh ios`, then open `clients/ios/Peebee.xcodeproj`.
Without one, `blood check ios` and `blood test ios` work anywhere, and `gh workflow run ios` builds it on
GitHub and takes a picture in a simulator. A minute there costs ten, so use it sparingly.

The window's loop sleeps until something happens. Wake it as `net.blood` does and don't poll.

To add something: a `Msg` for what the person does, a `Want` for the request it makes, and a branch in
`App.reply` for the answer. Test it in `app_tests.blood`, where no window or server is needed.
`heading()` marks a heading, and `v.decorative()` hides what a screen reader shouldn't repeat.
`v.describe(0, ALERT)` or `STATUS` after a text has it read out as soon as it shows. Put buttons side by side with
`on_lines`, and use `named_button` for names from outside, because `ui` squeezes words that don't fit.
The Tab key only goes to what is in the window. `App.keep_in_view` moves a list along so that there is always
more to go to. The arrow keys go to the places that `App.lines` gives. A new screen with a list has to be
named in `App.list` and in `App.lines`.


`app/` turns a state and an event into a new state and a list of things to do ("fetch this", "play
that from 1:40"). The hosts do them and send back what happened. It never touches the network, a
clock or a file, so both clients behave the same and it can be tested without a window.

Video goes in the `v.surface` slot `FILM`. The web host puts a `<video>` element there, under the
canvas, and the native host draws the pictures under the interface, as told below.

**What a host does to play** is six `Do`s (`Play`, `Pause`, `Resume`, `Seek`, `Alert`, `Stop`) and one
event, `Media`, sent when something changes and about four times a second while playing. The app needs no
timer: it counts in the film's own time. It reads the subtitles itself and asks with `Alert` to be told
when the line changes. `Host.can` says what the device decodes. If a file fails that the host said it
could play, the app asks the server once for a converted one.

In the native client the film has a way of its own to the screen, `clients/film/screen.inc`: the film first, from its
YUV, and the interface over it. With a graphics chip a shader makes the colours. Without one the processor does, and
they are copied into the window's buffer, because painting in software takes three times as long. `clients/film/ui.patch`
hooks it into Blood's `ui`, and `clients/build.sh` puts the patch in. `PEEBEE_SCREEN=draw` takes the shader anyway.

In the native client the film's clock leads, and starts when the picture of a jump is on the screen. The sound joins at the
place where the clock is, and the clock bends towards it by at most a hundredth, because a picture shown a little sooner is
hardly seen but a gap in the sound is heard. There is no ffmpeg program in it: `peebee-client`'s embedded decoder has the decoders built in.

In the browser, `web/player.js` lets `<video>` play the playlist where it can (Chrome and Safari).
`web/hls/hls.js` is fetched only where it can't, such as in Firefox.

A picture is a `Do.Picture`, and the host answers with a number for it. In the browser that is a slot,
and `peebee.js` lays an `<img>` over the canvas there. The native host decodes it on a request thread
and gives `ui` the points. `App.follow` asks only for posters near the window, and drops old ones.
Draw them with `poster()` in `browse.blood`.

**Clients don't have to wait for the server.** Real Jellyfin can serve the web client and answer the
native one: `TARGET=jellyfin e2e/run.sh web APP-1`.

The shared app requests visible pictures first. On iOS it starts one detail image, then the
nearest row of posters before the rest of the detail artwork. It counts decoded pixels across hosts,
targets 256 MiB of recent images and halves that target down to 64 MiB on iOS memory warnings.
Returning to the foreground restores one step. The native renderers reserve 32 of their 256 image
slots for other work. Desktop dispatches up to four picture requests per session across five
workers. The browser limits pictures to five so an API request can use the sixth HTTP/1.1
connection. iOS allows six pictures. Requests can finish after sign-out. Each host echoes the
session number so the app can discard those replies even if the new session requests the same URL.

A poster stays in `~/.cache/peebee/posters` under the SHA-256 of its address, which has a tag that changes with
the picture. A worker trims the oldest entries to 896 MiB when the folder exceeds 1 GiB. `perf/native.mjs` measures the native client.

### The headless player night

In a dedicated Linux checkout, set up the clients, source the tools environment and run
`clients/build.sh native` and `clients/film/build.sh --ubsan`. Run `tools/night-player.sh` for two
film passes, one with each helper, followed by the full codec zoo, the shared buffer model and
source tests. The runner uses up to two available CPUs and keeps a log for each suite, including
after a failure. Each film pass has a 900-second budget followed by top-ups to 5,000 random seeks
per fixture. Set `NIGHT_FILM_SECONDS` and `NIGHT_FILM_MIN_JUMPS` for a short check, and reuse the
printed `SEED` for a replay. An unexpected decoder restart fails the UBSan pass.

For an UndefinedBehaviorSanitizer run, build with `clients/film/build.sh --ubsan` and set
`PEEBEE_DECODER=build/peebee-decoder-ubsan` for `e2e/run.sh film` or `e2e/run.sh zoo`. The separate binary
instruments the helper's C code and links the usual pinned FFmpeg and dav1d libraries.

Use `e2e/run.sh film --min-jumps-per-film 10000` for a coverage run. After the timed phase,
the fuzzer tops up each film in the random fixture set to the requested seek count and reports
successful and requested seeks per film. This mode requires a real helper.

## What we learned about Blood 0.0.22

- A trap, such as an overflow or an index out of range, ends the whole server. Check every number that
  comes from a file or a request before calculating with it. `keys.blood` was tried on 12,000 broken files.
- `Vec.new_linear` holds running tasks. Blood runs as many blocked threads as you ask for, even on one core.
- `Shared.with_mutex(s) { mut x => ... }` passes failures on by itself. A `?` after it is an error.
- `Task.cancel` doesn't end a `Process.run` that is waiting. Use `spawn_io` and look up now and then,
  as `probe.blood` does.
- A poller inside a task scope wakes every second, whatever its timeout (`CANCEL_POLL_BACKSTOP_NS`
  in `std`). Outside one it sleeps until something happens. Blood seals the ways to leave a scope for a
  moment, so an idle server has to be outside it for real.
- `blood build --dev` takes 25 s where a release build takes 100 s. Run the tests on it with
  `PEEBEE=path e2e/run.sh peebee`.
- Another thread wakes the server with `std.sys.Waker.wake`. Never use a short timeout for that: it
  wakes an idle server.
- `provide` for a C function only works in `main` or a test. Other functions ask for it in `needs`.
- Child processes (`std.sys.IoChild`) and file handles must be consumed exactly once. To hold one in a
  list, use `Vec<Option<T>>` with `Vec.new_linear`, and swap it out to use it.
- `ui` on Linux needs Clang 19 and wgpu-native. `tools/setup.sh clients` installs both. The
  headers must be in `/usr/local`: Blood refuses a downloaded package any others.
- Read the source of the version we use, not the newest: `git clone --branch v0.0.22` of Blood's
  repository. The newest has functions 0.0.22 lacks.
- `ui` draws an empty text box's name inside the box, in the text's colour. `field()` in `draw.blood`
  hides it, because the name is above the box already.
- The tests read names and places, not looks. Look at a picture of every new screen as well.
- **`Window.upload_external` does nothing on Linux:** the function behind it is empty in 0.0.22, and it
  returns false. `Window.upload_image` and `replace_image` work, and take RGBA. There is room for 256.
- The browser host draws nothing for a surface: it only tells the page where it is. A clip of 0 by 0
  means that nothing is cut off.

The branch `wip-server-draft` holds a server written before the spec. It doesn't compile and gets some
behaviour wrong. Its name parsing and probe reading are in `server/` now. What is still worth reading
there is the JSON for tracks and media sources, playback decisions, and the HLS commands.
