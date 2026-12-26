# Player and harness, designed together

Marks: **[V]** I ran it here today (other agents were working, load 1.5 to 4). **[C]** calculated from a [V] number. **[A]** assumed. Prototypes in this folder: `eye.c` (press and see), `gen.mjs` + `snd.mjs` (marks), `look.mjs` (reads them back), `grab.mjs` + `paint.c` (lag of today's watcher).

## 0. Two findings that change the targets

1. **Today's jump numbers contain about 40 ms of the watcher itself.** `perf/jump.mjs:57` watches with `ffmpeg x11grab` at 60 Hz through a pipe. A window that paints itself was seen 34 ms later at best, 42 in the middle, 51 at one in 20 **[V]**. A target of 33 ms cannot be proved with it. `eye.c` asks X to say when something changed (DAMAGE) and reads one line by shared memory. Painted to seen: 0.8 ms middle, 4 to 5 at one in 20; the whole way from a key press through a trivial program 1.9 and 5.3 to 5.8 ms **[V]**. Our real app raises these events too **[V]**. **So the bar moves as well:** mpv's 99 ms has the same lag in it if it was measured with the same grabber. Measure mpv and us again with the eye before calling anything beaten, and never compare an old number with a new one.
2. **`jump.mjs:105` accepts any picture within 1 s of the target as right.** A keyframe that lies near counts. "First" and "exact" were never told apart. Its films have a keyframe every 4 s and only show the second. The new films show the picture's number.

One more warning: the brief's own floor for exact pictures in memory is 66/152 ms (file) and 189/224 (recording). The targets on screen are 70/120 and 90/160. Decoding from the keyframe on after the press can't reach three of these four. See risk 1.

## 1. What today's tests see, and what they miss

| Tool | Sees | Can't notice |
|---|---|---|
| `client.test.mjs` "shows" (l. 75) | average colour of the middle eighth of a PNG, films of one flat colour | wrong picture of the right film, old picture after a jump, torn, repeated, dropped, frozen |
| "a jump of" (l. 349, 587) | the clock in the accessibility tree, within 2 s | that the picture never followed the clock |
| APP-1970 (l. 413) | brightness, within 1.5 s | anything finer; the only test of what a jump shows |
| APP-1190 (l. 395) | ragged edges, 4 screenshots | the rest of the film |
| sound | nothing for native (l. 595 says so; SPEC "Not covered": "Sound") | silence, gaps, wrong place, out of step, wrong volume |
| `fuzz/play.mjs` | seconds in picture, tones in sound, after decoding | server only; plays nothing |
| `fuzz/files.mjs` | our own file reader with ASan | the player |
| `fuzz/line.mjs native` | app open, controls there | what is shown |
| `jump.mjs` | the second on the screen | see section 0 |

**Slow or flaky:** a screenshot starts ffmpeg each time; every key press starts `xdotool`; `until` polls every 200 ms for clients (`lib.mjs:14`); 25 `sleep(` in `client.test.mjs` **[V]**; `pace()` measures speed over 3 s of whole-second clock; "near" jumps wait 4 s each so that the player has loaded something (`jump.mjs:103`); 50 jumps where one in 20 is the third worst. The two frame-exact claims people care about (right picture, together with the sound) have no test at all.

## 2. The interface between player and harness

Rule: **pass or fail comes from outside** (the window's pixels, the sound server's output, `/proc`, the bytes at the door). What the player says of itself **explains** a failure and gives counts. A nightly test compares the two, so the player can't flatter itself (HARD-3497).

### 2.1 Shape of the player

```
clients/player/            package peebee.player: one state machine, no thread, no system call of its own
  step(now, happened) -> [do]         happened: Asked, Packet, Picture, SoundAt, Lost, Shown ...   do: Read, Decode, Show, Sound, Tell ...
services it needs:  Clock (std.sys.Clock) | Source (bytes at a place) | Decoder | Ear (sound out) | Screen
clients/native/            the layers people get: HTTP, helper process, PipeWire/Pulse/ALSA, window
clients/player/try.blood   peebee-try: the same package with other layers, no window
```
- Blood's own services do the injecting: `provide` swaps a layer and `std.sys.Clock` is made for it (`blood show std.sys.Clock`) **[V]**. No test branch inside the player.
- **Every jump has a number** (`run`, as `player.blood` has now). It travels on each packet, picture and sound block. `Show` refuses a picture whose number isn't the newest. This one comparison is what "newest wins" and "nothing old after a jump" rest on.
- **Pictures carry their time in the file**, not a count since the jump. Today `due()` is `from + taken / rate` after ffmpeg's `fps` filter (l. 250), so a wrong start can't be noticed by the player or by us.
- **Decoding in a helper process**, pictures in shared memory (memfd). The harness asks for this: "10,000 damaged films and the app never ends" can't be promised for FFmpeg inside our process, and `kill -9` of a helper is a test, while a crash inside is the end. No extra copy. One helper stays alive across jumps and films; a second, warm one makes a restart cheap.

### 2.2 `--trace FILE` (beside `--a11y-file`, which is the same kind of thing)

One JSON object a line, times in microseconds on CLOCK_MONOTONIC, so the eye's times can be laid beside it. The last 4,096 events are always kept in memory (fixed size records, about 128 KB **[A]**), so switching it on doesn't change what the player does; the file is written by another thread.
```
{"t":81230114,"e":"open","run":7,"from":"file","index":true,"video":"h264","w":1920,"h":1080,"rate":[24,1],"bits":8,"sound":"aac","hw":"none","lavc":"60.31.102"}
{"t":81230120,"e":"jump","run":8,"to":101.541,"by":"slider","held":false}
{"t":81231502,"e":"bytes","run":8,"at":10321920,"n":262144,"asked":1}
{"t":81236001,"e":"first","run":8,"pts":100.0}          first picture decoded, a keyframe
{"t":81262010,"e":"exact","run":8,"pts":101.541,"decoded":38}
{"t":81241900,"e":"shown","run":8,"pts":100.0,"n":3110400}   handed to the screen; n = bytes copied for it
{"t":81264100,"e":"heard","run":8,"pts":101.541}         first sample at the speaker, with the device's delay taken off
{"t":82000000,"e":"sum","pictures":24,"late":0,"dropped":0,"again":0,"gaps":0,"apart_ms":3,"held_mb":61,"held_s":[93.2,131.0],"decoded":24,"copied":74649600,"woke":51}
{"t":82100000,"e":"trouble","what":"helper","why":"signal 11","place":101.9,"again":1}
```
- **Privacy:** no title, path, address, item id, token, server or user name. Errors are words from a fixed list, never FFmpeg's text, which can contain an address. A test greps the trace for the film's name, the server's address and the token (part of APP-3490).
- The same lines serve bug reports and a stats overlay. An overlay is an extra by AGENTS.md: ask the owner; it needs only `sum`.
- **No commands go in.** Presses come from a real pointer and keyboard. That is what keeps it from being a backdoor.

### 2.3 Sound without a sound card

Two levels:
1. **Real code path:** a private sound server per test with a null sink, and a recording of its monitor. The app uses its ordinary Pulse/PipeWire output. Taking the sink away is the unplugged headphone. Neither server is installed here **[V]**: add `pulseaudio` to `tools/setup.sh clients`. Its null sink runs on a timer **[A]**. Calibrate once per run: `eye` paints white and plays a chirp at a known moment; that offset is subtracted. Expect about 5 ms of spread **[A]**.
2. **Clock ear:** a layer that swallows samples at 48,000 a second of whichever clock is provided, with settable delay, block size, drift (0.1%), and stalls. mpv's `ao_null.c` has the same knobs (`latency`, `outburst`, `broken-delay`, `speed`); drift and stalls are where sync code breaks.

### 2.4 The eye (`e2e/eye.c`, about 150 lines, compiled by `run.sh`, one process for a whole suite)

Presses by XTEST and watches by DAMAGE in the same process on the same clock. Reads two lines of the window, at 18% and 82% of the picture's height, and reports `{t, top, bottom}` as picture numbers. `top != bottom` is a torn picture. Reading a line took 0.02 to 0.05 ms **[V]**, so watching doesn't disturb. It replaces `xdotool` and screenshots in player tests only. Controls cover the lower line while shown, so then only the top line counts.

### 2.5 `peebee-try`, the same player without a window

`peebee-try FILM [--clock real|fast] [--seed N] [--jumps N] [--faults LIST] [--trace F] [--pictures F] [--sound F]` With `--clock fast` time moves on when all work for that moment is done, and the decoder answers in order. The result depends on the seed only: a failure prints `--seed N --until K`, and halving K finds the shortest run that fails. `--pictures` writes the numbers read from each picture given to the screen, `--sound` what the ear swallowed.

## 3. Test films (`e2e/films.sh`, kept in /tmp/peebee-films by the script's hash)

**Marks, tried out [V]:** picture: 20 cells across, 8% high, at two heights: white, black, 16 bits of the picture's number in Gray code, 2 parity bits. 480 of 480 numbers read right after H.264 (also at 200 kbit/s), open GOP, HEVC 10 bit, VP9, MPEG-2, HDR10 and an odd-sized 4:4:4. **SVT-AV1 preset 12 spoilt 10 or 11 of 480** at any setting I tried; libaom (`-cpu-used 8 -usage realtime`) none. Use libaom. Sound: a 60 ms chirp at each second, then the second's number as 16 tones, over a quiet steady tone. A break in the steady tone is an underrun or a click. All numbers right after AAC, Opus, AC-3, E-AC-3, MP2 **[V]**. The encoder's own delay shows: AC-3 and E-AC-3 5.33 ms, MP2 10.02 **[V]**, and AAC copied from MP4 to Matroska 21.33, so `films.sh` runs `look.mjs` on each film and writes `films.json` (each picture's time, sound offset, length). That is the truth tests compare with. A rotated film read 0 of 480: a missing turn is noticed.

20 s, 640x360, 24 a second, keyframe every 2 s unless said. Time and size measured at `nice 19` on the busy machine:

| Film | How | Time, size | For |
|---|---|---|---|
| h264.mp4 | x264 ultrafast, 2 B, AAC, header last | 1.3 s, 3.0 MB [V] | base |
| fast.mp4, frag.mp4, base.mov | copies: faststart, fragments, mov | 0.1 s each | containers |
| opengop.mkv | x264 veryfast, 3 B, open-gop=1, AC-3 | 1.2 s, 1.6 MB [V] | pictures that must be left out after a jump |
| rare.mkv | keyframe every 10 s | 1.3 s | long way to the exact picture |
| hevc10.mkv | x265, 10 bit, Opus | 5.2 s, 1.2 MB [V] | 10 bit |
| hdr.mkv | x265, bt2020 PQ, E-AC-3, three colour patches | 4.5 s, 1.5 MB [V] | HDR to ordinary screen |
| av1.mkv | libaom, Opus | under 10 s, 1.8 MB [V size] | AV1 |
| vp9.webm | realtime 8, Opus | 1.8 s, 2.3 MB [V] | VP9 |
| mpeg2.ts, mpeg2.mpg | 3 Mbit/s, 2 B, MP2 | 0.8 s, 7 MB [V] | recordings |
| tv.ts | 720x576, 50 fields, MPEG-2, 64:45 dots | 1.9 s, 10 MB [V] | interlaced, wide dots |
| record.ts | h264, keyframe every 8 s, no index | 0.1 s | recording |
| late.ts / wrap.ts | copy, starts at 3600 s / 10 s before the 33 bit clock wraps | 0.1 s, 3.3 MB [V: it wraps] | clocks |
| jump.ts | two pieces glued, clock leaps by 5,000 s in the middle | 0.2 s, 3.2 MB [V] | clocks |
| vfr.mkv | some pictures left out, `-fps_mode vfr` | 0.9 s, 2.3 MB [V] | uneven rate |
| rate60, rate23976 | 60; 24000/1001 | 1 to 3 s | rounding |
| odd.mkv | 641x361, 4:4:4 | 1.3 s, 4.8 MB [V] | odd sizes |
| turned.mp4 | marks drawn sideways, `-display_rotation 90` | 1.4 s | rotation |
| noindex.mkv | copy, `-live 1` | 0.1 s, 3.0 MB [V] | no index |
| sound-late, sound-short, silent, sound-only-gap | sound from 3 s; ends at 12 s; none; missing 8 to 11 s | 0.1 to 1 s each | sound |
| hurt.mp4, hurt.ts | 40 KB of noise at 45% | copy | damage in the middle |
| cut.mkv, cut.ts, cut.mp4 | first half only (the MP4's header is gone) | copy | truncated, unplayable |
| grow.ts | the test adds 64 KB every 100 ms | none | growing |
| uhd.mkv | 3840x2160 at 60, 6 s | 8.5 s, 9 MB [V] | size limits, copies |
| small.mp4, small.* | 320x180, 2 s, each codec and container | under 1 s, 110 KB [V] | fuzzer, soak |

About 65 MB and 50 to 60 s once **[C]**, then kept. The regular suite needs twelve of them (about 15 s once). For speed: `/tmp/peebee-jumps` stays 1080p, 8 Mbit/s, 4 min, but gets picture numbers in place of seconds. Making it is a one-off outside every budget.

## 4. The suite

New file `e2e/player.test.mjs`, run by `e2e/run.sh player`. One server, one library with all films, one app opened once and used by all tests, each starting from a film's page. Presses and pictures through the eye. `check-spec.mjs` reads any `*.test.mjs`, so the rows are covered by it. Web takes the same rows later where a browser lets us; native first, title tag `[native]`.

### 4.1 Regular: SPEC.md, "Playing" (issue 349 has 3490 to 3499)

| ID | Proposed wording | Checked by (each under 5 s) |
|---|---|---|
| APP-3490 | After a jump the picture is exactly the one that belongs to the new time, in any kind of film, also while paused. An earlier picture may show for a moment, but none from before the jump. | paused; 3 jumps with the slider in h264, opengop, record.ts; place from the "Position" control; picture number equals `films.json` for that time; every number seen between is from the target's keyframe up to the target; trace has no private words |
| APP-3491 | Of several jumps, the last one counts. Nothing of the earlier ones is shown once a picture of the last one was. | 12 presses 15 ms apart back and forth; after the last press only numbers that fit it; exact within 1 s |
| APP-3492 | While an arrow key is held down, new pictures keep coming, and letting go stays at the last place. | 60 presses at 30 a second; at least 30 different pictures; no gap over 150 ms; ends exact |
| APP-3493 | Picture and sound belong together, within 40 ms, also after a jump, a pause and at another speed. | eye against ear: 4 chirps, a jump, 3 more, 1.5 times as fast |
| APP-3494 | Every picture of a film is shown once, whole and in its turn. | 4 s of h264 and vfr: numbers rise by one, none torn, each on screen for its time within 20 ms; at most 1 late on a busy machine, retried once |
| APP-3495 | A damaged part of a film costs only that part. What comes after plays, with its sound in step. | hurt.mp4 and hurt.ts from 1 s before the damage; numbers after the next whole keyframe are right within 3 s |
| APP-3496 | If decoding a film breaks off, it goes on by itself where it was. If it breaks at the same place again and again, "Can't play this" appears. The app stays open. | `kill -9` of the helper: next right picture within 500 ms, position within 1 s; three more kills at one place give the words |
| APP-3497 | When the server can't be reached, the film plays on as far as it is loaded, then waits and says so, and goes on by itself when the server is back. | door.cut(); pictures go on; "Waiting" shows; door.mend(); goes on with the next picture, none left out |
| APP-3498 | When the headphones or speakers go away, the film goes on, with sound from the next ones if there are any. | remove one null sink of two; chirps go on in the other within 1 s; remove both: pictures go on; add one: sound returns |
| APP-3499 | A recording that starts at a strange time, or whose clock jumps or starts again, begins at 0:00, has its right length, and can be jumped in. | late, wrap, jump.ts: position at start, over the seam, a jump across the seam |

In all: ten tests, about 35 s, plus 6 s to start **[C from the waits above]**. The hard budgets of section 5 are read from the same runs' traces and cost nothing extra.

### 4.2 Nightly: SPEC.md, "Hard days"

| ID | Proposed wording | How, and time on one core |
|---|---|---|
| HARD-3490 | Every kind of film plays from start to end with every picture and every second of sound in its place. | all films, `--clock fast`: about 30 films, 1 min |
| HARD-3491 | 10,000 jumps to random places, at random moments, in every kind of film, never show a wrong picture. | below, 5 min |
| HARD-3492 | 10,000 damaged films neither end the app, nor keep it busy, nor stop the next film. | below, 13 min |
| HARD-3493 | 72 hours of film leave memory as it was. | below, 25 min |
| HARD-3494 | A film that is still being recorded can be watched to its newest picture, and jumped in. | grow.ts, real app, 30 s |
| HARD-3495 | Whatever breaks, and in whatever order, the app ends up at the right picture or says why not. | seeds of: kill helper, cut the line, slow line, hung server, sink away, stalls, among random presses; `--clock fast` 5 min, real app 3 min |
| HARD-3496 | After the computer slept, a film goes on where it was, in step. | clock leaps by 8 h with sockets and sink gone (fast); real app stopped by SIGSTOP for 5 s. Not real suspend |
| HARD-3497 | What the player's trace says is what is seen and heard. | 200 jumps on screen: `shown` against the eye within 5 ms **[A, set after a first run]**, never earlier than it |
| HARD-3498 | It plays the same pictures with every FFmpeg that the systems we support bring. | HARD-3490 and 500 jumps in the four images of `tools/try-app.sh`; weekly, needs the images kept |
| HARD-3499 | When the computer is too slow for a film, the sound goes on, pictures are left out evenly, and they catch up. | decoder layer made 3 times too slow; the gap between shown pictures never over 250 ms; within 40 ms again after 2 s |

**10,000 jumps.** 360p films decode at 0.5 ms (H.264) to 1.2 ms (HEVC) a picture on one thread **[V]**. Half a 2 s GOP is 24 pictures, so 12 to 28 ms a jump: 10,000 in 2 to 5 min **[C]**. Checked for each: the exact number, nothing outside keyframe..target, nothing from an older jump, sound second right, counts within budget. A third comes before the last is done; places lean to the nasty (0, last picture, keyframe and its neighbours, the seam in jump.ts). None wrong in 10,000 means under 3 in 10,000 with 95% certainty **[V arithmetic]**, and the seed changes nightly. Then 1,000 on the real screen (2 min **[C]**), and all 10,000 on the real screen once a week (20 min **[C]**), because that also tests upload and present.

**10,000 damaged films.** Mutations of small.* made in memory: bytes, holes, sizes in headers, cut, glued, shuffled packets. Per film: open, 3 jumps, play the rest, then an undamaged film that must play. Bare ffmpeg took 76 ms for such a film with a new process each **[V]**, so 13 min **[C]**, and less in our helper, which lives on. Limits: 2 s of work each, 200 MB. A helper may die and is counted; its file and seed are kept as in `files.mjs`. **The app dying, or the next film failing, fails the run.** Half the nights with ASan on our own code around FFmpeg, then 3,000 films (2 to 3 times slower **[A]**). 100 a night go through the real app (2 min).

**72 hours.** At 320x180 a picture and its sound decode in 0.24 ms **[V]**: 72 h of 24 a second is 6.2 million pictures, 25 min **[C]**, with a jump each film-minute and another film each film-hour. Sampled each film-hour: private memory, open files, threads, and the player's count of packets and pictures alive. Fails if the slope (Theil-Sen, after hour 6) is over 0.1 MB a film-hour, or if anything is alive after Stop. That finds leaks per picture, packet, jump and film. It can't find leaks per real hour (sound server, X, graphics driver). For those: **72 real hours with the real app before a release**, at `nice`, on a machine that is ours (GitHub ends jobs after 6 h), with the same limits. Nobody should write "72 hours" in the release notes from the fast one alone.

**Order of a night:** two cores, two lanes. Lane 1: soak, 25 min. Lane 2: films 1, jumps 5, damaged 13, faults 5 min. Then alone: real app 8 min. 35 min altogether. It doesn't fit in `nightly.yml`'s 45 minutes beside what is there: a job of its own, only when `clients/` changed, or on our own machine for free.

## 5. Speed

### 5.1 Hard budgets: counts, in the regular suite, on any machine

| Count | Budget | From |
|---|---|---|
| programs started per jump | 0 | `/proc` |
| pictures decoded per jump | from the keyframe to the target, and at most 4 more; 0 when held | trace, `films.json` |
| extra pictures decoded for a jump that was replaced | 2 | trace |
| requests per jump | 0 held, 1 with an index (2 if sound lies elsewhere), 4 without | door's log |
| bytes per jump | what lies from keyframe to target, and at most 512 KB | door's log |
| copies per picture | 1 in software, 0 on the graphics chip; 3.2 MB for 1080p 8 bit (RGBA today: 8.3) | trace `copied` |
| wake-ups while playing | 2 per picture and 25 a second; paused 0 for 2 s | `voluntary_ctxt_switches` of all threads |
| pictures dropped or repeated, 360p24 | 0 | eye |
| alive after Stop: packets, pictures, memfds, threads beyond the first film's | 0 | trace, `/proc` |
| memory held for jumps | the limit that was set, plus 10% | `/proc` |

These wobble by nothing or almost nothing, so one run is enough, and they catch most of what would make it slow. Budgets are first targets: tighten when met.

### 5.2 Times: `perf/jump.mjs`, new inside, same results files

- **First and exact from the same press:** *first* is the first picture that belongs to the new jump (number from the target's keyframe up to the target), *exact* is the target's number. Both from the eye. The trace splits each into press, bytes, decoded, handed over, seen.
- **Proof, not luck:** a number is met only if it holds with 95% certainty **[V arithmetic]**:

| Jumps | "1 in 20 under L" holds if at most ... are over L | "middle under L" if at most ... are over |
|---|---|---|
| 60 (quick) | 0 | 23 |
| 200 (full) | 4 | 87 |

- **Quiet or void:** before and during each block read `/proc/stat`: other work over 5% of a core, or any stolen time over 1%, voids the block and it is repeated, at most three times, then "can't tell" and not "passed". Random wait of 150 to 400 ms between jumps, so they don't fall in step with the screen.
- **mpv in turns:** blocks of 25 jumps, `A B B A`, same films, same places, same eye. mpv gets a window of the same size and an `input.conf` made by the script, one key per place (`seek T absolute+exact`), so both begin with a real key or press. Its first picture with `absolute+keyframes`, on its own. Kept as `jump-mpv.json`. "Better than mpv" means: the 95% interval (bootstrap over blocks) of the difference lies below 0 for the middle, and our one in 20 is under theirs. mpv is Ubuntu's 0.37 with software Vulkan or OpenGL, whichever is faster for it: be fair or it proves nothing.
- `perf/bench.mjs ab` compares two of our versions. Its `ABBAABBA` and "can't tell" are right; let it take `jump` as a stage.

| Row | Target ms, middle / 1 in 20 | How | Quick / full |
|---|---|---|---|
| PERF-17 loaded already, exact | 33 / 60 | 3 s back, 3 s forward in turn, so nothing has to load between | 20 s / 60 s |
| PERF-18 file, repacked: exact | 70 / 120 | random places over 12 s away | 25 s / 80 s each |
| PERF-20 file, repacked: first | 40 | same presses | - |
| PERF-18 recording, exact; PERF-20 first | 90 / 160; 50; all come | same | 25 s / 80 s |
| PERF-19 encoded by the server | mpv's | same, waits are the server's | 25 s / 80 s |
| PERF-21 Play to first picture | 150 | film's page, Play, Back | 20 times 30 s / 60 times 90 s |
| PERF-22 held arrow key | a picture every 50, last one exact | 3 s holds at 30 presses a second; middle gap, and none over 120 | 5 holds 20 s / 20 holds 70 s |
| PERF-23 the counts of 5.1 | see there | regular suite | - |
| PERF-24 4K60 on an Intel laptop | 0 dropped in 60 s | **not provable here**, see risks | - |

Ours alone: quick 3 min, full 9 min; with mpv in turns 6 and 18 **[C]**. Quick before merging player work, full once a night on our own machine, never on GitHub's. `targets.mjs`: 17 to 19 get the new limits, 20 to 24 are new; all old results are thrown away in the same commit that brings the eye.

### 5.3 Where the 33 ms go

Press reaches the app 1, state and cached picture 1, upload and draw 20, waiting for the screen's beat up to 8 on average at 60 Hz, seen 1 **[A]**. Drawing took about 65 ms in the brief's measurement, part of which was the grabber. The window presents in FIFO (`clients/pkg/ui/linux/wgpu_linux.c:479`). So this row is won in the window code: planes uploaded as they are, only the film's quad drawn, no full scene again. Measure `shown` to seen first, before any other work on this row.

## 6. Order of work

1. `eye.c`, marks, `films.sh`, new `jump.mjs`; measure mpv and today's app with it. No player code is needed for this, and it settles what the bar is. APP-3490, 3491 and 3494 should fail on today's player: that proves the tests.
2. `peebee.player` with Clock, Source, Decoder, Ear, Screen; `peebee-try`; HARD-3490 and 3491 from the first day that a picture comes out.
3. Helper process, damaged films, APP-3495 and 3496 before any speed work: isolation decides where memory lies.
4. Window path and cache; the budgets become hard as each is met.
5. Sound server tests, faults, soak. Then ffmpeg pipes and `relay.blood` go.

Few unit tests by AGENTS.md: the clock-and-sync state machine is the only candidate, and `peebee-try` with a seed covers it.

## 7. Risks

1. **Exact targets below the brute floor.** File 1 in 20: 120 on screen against 152 in memory. Recording: 90/160 against 189/224. Only work done before the press (pointer over the slider, key direction), less decoding per picture, or an index built while reading can close it. The harness must therefore press **cold** (pointer arrives with the press) and **warm** (rests 300 ms on the bar first), and report both. Reporting only warm would be fooling ourselves. If cold misses, the owner should see that number.
2. **What this machine can't show:** hardware decoding, 4K60, Wayland, real vsync, real sound cards, suspend. Here only their counts (copies, uploads) hold. `peebee-try --laptop`: a two minute run that a person starts on an Intel laptop, giving one trace file. Until such a file exists, PERF-24 is "not measured", not "met".
3. **Fast and headless runs pass while the real thing fails:** real threads, driver and sound server are outside `--clock fast`. Against it: 1,000 jumps and 100 damaged films a night in the real app, HARD-3497, and the 72 real hours before a release. Smaller: PulseAudio's null sink may jitter more than 40 ms allows on a busy machine (then judge by the middle of 5 chirps); the shared app for all tests hides a dirty start (each test ends on the film's page, or reopens it).

Not checked: issue #349 itself (no access from here, only the brief), mpv's behaviour (not installed here), PulseAudio, DAMAGE on XWayland.
