# Peebee's own player on Linux: the plan (draft 2)

Made from four designs (branch `player-design`, folder `design/`) and the answers of Codex Pipit and Siskin. The owner wants: jumps faster than mpv, rock-solid, **no known bugs**, heavy fuzzing and hostile testing, and constant work on speed. Player and tests are designed together.

## What we know
- With a player that takes no time, a jump still takes about 100 ms here (Siskin). About 54 to 69 of it are our drawing: the window is painted about three times over in software. About 40 is the old watcher (`x11grab`). **The screen comes first**; no decoder can repair it.
- Copying the picture straight into the window's buffer: 8/14 ms, with controls 14/21 (measured with flat pictures).
- FFmpeg's libraries give the first keyframe in 8 to 10 ms and the exact picture in 56 to 67 (middle).
- A helper process costs about 0.01 ms a jump. Killed until ready again: 23/33 ms.
- Not measured by anyone: a real graphics chip, Wayland, a real sound card.

## Shape
```
app (Blood)                                                helper `peebee-film` (C, one per film, sandboxed)
 Film: one state machine. Its services: Clock, Source,      two readers over the app's bytes (picture, sound)
 Decoder, Ear, Screen (real layers, or test layers)         libavformat, libavcodec, libswresample, bwdif
 Store: the film's bytes, 256 KB blocks, 128 MB   ──────▶   decodes straight into the shared pictures
 Screen: our patch to `ui`                        ◀──────   pictures (YUV), sound (48 kHz stereo float)
 Ear: one sound stream per film, libpulse
```
1. **No FFmpeg struct is ever read in Blood.** The helper has no network, no files, no sign-in token. The app believes nothing the helper says before checking it.
2. **One goal, not a queue.** Each jump has a number (`run`) that only grows, also over a new helper. Every picture and every piece of sound carries it. The app shows a picture only if its number is the newest. While a key is held, a keyframe of an older jump may be shown if it is newer than the one on screen.
3. After a jump the keyframe is shown first, then the same decoder runs on to the exact picture: the last one whose time is at or before the goal.
4. **Snap:** where one dot of the slider is several seconds wide, the nearest keyframe within half a dot is the answer. Keys, resume and typed places are always exact.
5. The film clock is ours. The picture starts it, the sound joins and then steers it. No jump waits for sound. Pictures go by their own times, never by counting.
6. The app fetches all bytes, so a dead helper costs no fetching, and `relay.blood` goes away.
7. Same behaviour on a real Jellyfin server: whatever our server adds (`/Peebee/…`), the player does without when it isn't there.

## The joint: `clients/film/film.h` and `film.blood`
Part C puts this in first, within the first hour. Changing it later takes one comment in #349.

Socket: `SOCK_SEQPACKET`, fixed messages of 128 bytes, little endian, `{u32 kind, u32 version, u64 run, …}`. Times are i64 microseconds of film time, starting at 0 (the helper takes off the file's start time). Shared memory: sealed `memfd`s; the helper has the film's bytes read-only, the app has the pictures read-only.

| App to helper | |
|---|---|
| `OPEN` | size of the file, or that it grows; limits |
| `GOAL` | run, time, mode (exact, snap with slack, glance), byte hint or -1 |
| `HAVE` / `NONE` | block N lies in slot S / can't be had, and why. A slot stays untouched until the helper gives it back |
| `FREE` | this picture slot may be written again |
| `TRACK` | another sound track, at this time |

| Helper to app | |
|---|---|
| `NEED` | cursor (picture or sound), block N |
| `BACK` | film slot S is no longer read |
| `KIND` | one per track: codec, language number, size, pixel shape, turn, colour, length |
| `PICTURE` | run, time, how long, slot, offsets, strides, size, layout, bits, colour; keyframe, exact, or following |
| `SOUND` | run, time, place and length in the ring |
| `END` / `TROUBLE` | run; a code from a fixed list, never FFmpeg's text |

## Parts, all starting now

| | Part | Who | First piece to merge |
|---|---|---|---|
| **A** | **Measuring.** `e2e/eye.c` (real press, sees a change in under 1 ms), films whose pictures carry their number, `films.json`, new `perf/jump.mjs` with first and exact apart, cold and warm, mpv in turns | Linnet | the eye, the films, mpv and today's app measured again. APP-3490, 3491, 3494 written and failing |
| **B** | **Screen.** The patch to `ui`: YUV in, film in its own pass, copy route without a chip, no black underneath. A jump waits up to 12 ms for its picture before the controls are drawn. When it was really shown, given back to the app. Later the Wayland surface and VA-API | Robin | the stand-in player (answers at once) under 25/40 ms with the eye |
| **C** | **Helper.** Our own small FFmpeg build (pinned, static, short list), `film.h`, demux, decode, sandbox, limits | Codex Pipit | `film.h` and a helper that answers `GOAL` with the right picture for all films of part A |
| **D** | **Core.** State machine, Store with its HTTP reads, goals, clock, watchdogs, starting a new helper; `peebee-try`: the same code without a window, with a fast clock and a seed | Siskin | `peebee-try FILM --jumps 1000 --seed N` without a wrong picture |
| **E** | **Sound.** One libpulse stream always fed, then ALSA, then none; joining, fades, speed without changed pitch, devices that come and go | Merlin | recorded sound from a null sink, within 40 ms of the picture |
| **F** | **Breaking it.** A false helper that lies, a false app, damaged films, faults in any order from a seed, ASan and UBSan builds, a leak check, its own nightly job | Codex-PB15 | 1 million false messages; 10,000 damaged films through C's helper |
| **G** | **Server.** The keyframe at or before a time, with its byte, for the file in question; off the main thread and with a time limit; answers for a changed file never stale | Plover | `GET /Peebee/Videos/ID/Key?at=` |

I review and join, so Robin can build. Until A's films are merged, use `design/harness/gen.mjs`; until C's helper exists, D uses a decoder that draws numbers, and E a tone.

## How we get to no known bugs
1. **The tests come first**, APP-3490 to 3499 in SPEC.md, about 40 s in all: exact picture; newest wins; pictures while a key is held; sound and picture within 40 ms; every picture once and whole; damage costs only that part; killed helper goes on; server gone and back; sound device gone; strange clocks.
2. **What the player says never decides a test.** The eye, the recorded sound, `/proc` and the bytes at the server's door do. The player's `--trace` explains a failure. It never holds a title, address, ID or token.
3. **Every part is attacked by somebody else, of the other kind** (Claude's work by a Codex, and the other way round), before it is merged: try to break it for 30 minutes, and write down what you tried. Robin and I pick who.
4. **Every fault found becomes a seed or a film** that stays and runs every night. A fault without a test that failed before isn't fixed.
5. **Nothing is retried until green.** A test that fails 1 in 100 is a fault, in the test or in the player: find out which.
6. **Every night:** all films from start to end; 10,000 random jumps; 10,000 damaged films (half with ASan); 5 minutes of faults in random order; 72 film-hours in fast motion for leaks. New seeds each night.
7. **The old player goes** in the same change that turns the new one on. No switch between two players for people.
8. It ships when there is no open player fault, seven nights in a row are clean, and somebody has watched films on a real laptop.

## Speed
Middle / 1 in 20 in ms, from the real press to the real picture, with the eye:

| | First picture | Exact |
|---|---|---|
| Loaded already | 33 / 60 | reported, no limit yet |
| File, repacked | 40 | 70 / 120 |
| Recording | 50, all come | 90 / 160 |
| Play | 150 | |

Key held: a new picture every 50 ms, the last press wins. These stay as they are until A has measured; then I say openly which can't be reached here, and why.

**Counts, checked on every change:** 0 programs started per jump; no picture decoded beyond keyframe to goal + 4; 0 requests for what is loaded, 1 for what isn't; 1 copy per picture; paused: 0 wake-ups; nothing left after Stop.

**Scrubbing:** whoever finishes a part takes the slowest step in the trace next, whoever's it is. A change for speed shows before and after with the same eye, in turns.

## Order of joining
A's eye → B with the stand-in → C and D without a window → D in the window without sound → E → old player out → echo (small copies of what just played, only if 33/60 needs them), decoding on press, graphics chip.

## Left out
Filters except bwdif, a second guessing decoder, own demuxers, scripts, bending the film's speed to the screen, HLS pieces without libavformat, stats on the picture.
