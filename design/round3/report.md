# Last review before the build-out
Reviewed: `origin/issue-349-first-jump` at **6964106** (it moved while I read: the real C helper joined at 19:47). Lines are of that commit.
**[P]** proven by running it here, **[R]** read, **[A]** assumed. Programs: `/tmp/player/r3/` (`app.py` = a small app side in Python that lends like `core.blood`; `t1..t9.py`; `src/clients/film/joint_tests.blood` = 5 tests of the real core, **all 5 fail today**). Helper built from the branch with the trial's FFmpeg 8.1.4. Machine was busy (load 3 to 5): counts are good, times only rough.

**Verdict:** the shape is right and the block loans hold (about 3,300 jumps of the real helper through the real core, one gave up (bug 3), 0 wrong pictures). But an ordinary film can't be started at 0:00, one failed jump spoils the next, and a paused film reads itself to the end. None of the present tests can see these.

## 1. Bugs in the code that exists

**1. A jump to 0:00 fails on ordinary films. [P]** `helper.c:202,220`; `core.blood:235`
Film time starts at the earliest track. With AAC the sound begins 21 ms before the picture, so no picture is "at or before 0": `best` is empty, `jump` gives 0, `TROUBLE corrupt`. `a.mp4` (plain x264 + AAC by ffmpeg) at 0: TROUBLE. A film whose picture starts 0.5 s in: every goal below 0.5 s.
Mending only the helper isn't enough: the core refuses a final picture later than goal + 1 ms, returns nothing, and the helper is killed (test `first`).
Mend: before the first picture, the first picture is the answer. Both sides, and in rule 6. The core can't check it alone: accept a later one when the helper flags it as the film's first (new flag bit), or when goal < 10 s.

**2. After one failed jump the next good one kills the helper. [P]** `core.blood:92`, `227-229`, `258-262`
`TROUBLE` for *this run* sets `.Failed`. `jump` only leaves `.Ready` and `.Ended`, so the state stays `.Failed`. The next jump's correct final picture meets `state != .Seeking` and `picture.last`, which counts as a broken rule: `.None`, kill, count a death. Three bad spots look like a helper that keeps dying.
Mend: this-run trouble goes to a state that `jump` leaves; only whole-film trouble is final. (Test `trouble`.)

**3. Open GOP in MP4: about 1 jump in 50 fails. [P]** `helper.c:193,220`
MP4 is searched by decoding time, so the seek can land on a keyframe that is *shown after* the goal. The first picture is then too late, `best` is empty: CORRUPT. 3 of 150 on `open.mp4`; `peebee-try` shows it too (`dopen.mp4 --seed 3 --blocks 16 --kill 7`: jump 36). The trial's own program needed the same step ("back 2" in 200 on k5.mp4) and has the cure: if the first picture is after the goal, seek to before that keyframe and try again. It never reached `helper.c`.

**4. A paused film reads itself to the end. [P]** `core.blood:214-219` with `helper.c:73,84` (and `numbers.c:28`)
The core lends ahead. The helper returns every block that it isn't waiting for *at once*. Each return makes the core lend the next one, and so on to the end of the file. Test `paused`: **382 of 382 blocks** fetched after one `NEED`. On an 8 GB film: 8 GB from the server for one jump, the store flushed again and again, a core busy while paused. About 90 HAVE and 90 BACK a jump where 5 blocks are needed.
Mend: reading ahead goes into the *store*, it isn't lent. `BACK` must not move the reader. Lend the block at `NEED.byte` and at most the next one; the next `NEED` moves the window. `ahead()` then only limits `want()`.

**5. Two quick presses on a Matroska film make later jumps read the whole film. [P]** `helper.c:95-98,104`
FFmpeg reads the index (Cues) at the *first seek* and marks it as done before it starts (`matroskadec.c:4351`). A second press interrupts that read; the index is gone for good. The overtaken jump to 61 s read 36 blocks instead of 2, the next one to 90 s 19 instead of 3, to 110 s 26. On a real film that is gigabytes, and only a new helper cures it.
MP4 in fragments marks the same way (`mov.c:11314`) [R], but survived here. Round 2 warned of this (no. 18); draft 3 lost it.
Mend: a new goal never interrupts opening or `av_seek_frame`, only the reads after it. Longer than 300 ms: throw the format context away, open again.

**6. Damage costs the jump, not the picture. [P]** `helper.c:209-211,215`
One packet that the decoder refuses ends the whole jump. 40 holes of 400 bytes over about 1 s of film: **all goals over 4.5 s fail**, and by bug 2 the jump after too. Mend: count errors, go on, set `FILM_DAMAGED` (never set today); TROUBLE only if the end is reached without a picture.

**7. "This film can't be played" gets lost, and the app starts a new helper for ever. [P]** `helper.c:262,309`; `tryout/main.blood:111-113,137-138`
The helper says TROUBLE and exits. If one of our messages lies unread, the kernel gives the app `ECONNRESET` *before* the waiting message (`ex.c`). And a failed send sets `gone`, after which nothing is read any more. 150 films that can't be opened: 98 broke a send, 7 a receive, so **105 of 150 lose the reason**. The window will be built like `peebee-try`: a loop of dying helpers on one bad film.
Mend: after whole-film TROUBLE the helper stays and only takes messages; the app ends it. The app, on any failure, receives until 0 or end (the reset comes once, then the message) before it calls the helper dead.

**8. A held key shows nothing. [P with the core, times from the trial]** `core.blood:227-231`
Glances of an older run are thrown away. Keys repeat every 33 ms, a keyframe costs 65 to 77 ms on the demanding films. Test `held`: 59 glances, **0 shown**. The helper too checks for a newer goal at each step (`helper.c:197-200`), against rule 7, and has no glance mode at all.
Mend: while the newest goal is a glance, show an older glance if its number is newer than the one on screen.

**9. A late word about the old helper frees the new helper's pictures. [P]** `core.blood:81,106-110`, `film.h:98`
Numbers start at 1 again with each helper. `up(9)`, sent for the old one's picture, frees the new one's 1 to 8 while one is on its way to the screen (test `stale`). And `peebee_joint_start/stop` unmaps the pictures at once (`joint.c:59`): whoever still draws the last picture then crashes the *app*.
Simplest mend: Robin's `screen_put` **copies the whole picture** (`screen.inc`). So copy, then FREE at once. Drop `leaving`, `up`, and the "one before is needed" rule. That also ends the lock-up when a hidden Wayland window gets no more frames.

**10. Good pictures that the app takes for hostile. [R]** `message.blood:174-197`, defaults line 25
Upright 4K (2160 x 3840: phones) breaks `most_h` 2304. Pixel shape above 65,535, a negative picture time (recordings with pictures before the start) and a negative or absurd length also mean: kill, start again, same goal, same picture, kill. 2,733 films with damaged headers brought none of these, so they are rare; but it is a loop. Mend: the helper clamps before it sends (length to 0, shape to 1:1, time to 0) and says UNSUPPORTED for size; the app limits area and longest side, not height. Three deaths at one place: stop and say so.

**11. Small.**
- `helper.c:31,84`: the reader thread ends the helper when 279 returns wait. Proven with 320. Can't happen with one cursor (at most 160 lent), can with sound and 4K. An outbox, or bug 4's mend.
- `helper.c:190`: a recording without a hint is decoded from byte 0: 3 s for minute 2 of a tiny film; minutes for a real one. The fallback must be a search by time.
- `helper.c`: sound isn't discarded (`discard = AVDISCARD_ALL`), so its bytes are read for nothing. `codec_tag` is 0 in Matroska; send our own FourCC from the codec's number. No PDEATHSIG, though `joint.c:69` counts on it.
- `core.blood:129-151` walks all slots for each wanted block, every round: up to 320 x 512. A map from block to slot.
- `joint.c:51-56` waits for the helper to be gone, on the window's thread. With a graphics driver that hangs, this wait has no end. Reap later, on another thread.
- Matroska with AAC: ffprobe here says the film starts at -21 ms, FFmpeg 8.1.4 without an AAC decoder says 0. When the sound decoders come, every film time shifts by 21 ms against the server's. One rule, one test.

I checked and found right: all offsets of `film.h` against `message.blood`; no arithmetic before limits; seals; descriptors and close-on-exec; `MSG_TRUNC`; loans through deaths, late and mixed blocks.

### Why the tests are green
- `e2e/fuzz/film.mjs` runs only `numbers.c`. **The real helper is in no test.**
- "At rest no block may be out" checks `blocks > o.blocks` (`tryout/main.blood:92`), but at most `blocks - 2` can ever be out: it can't fail. That hid bug 4. Check for 0, and count reads.
- `--kill` strikes only when the helper has just finished (`:97-101`), never while it reads or decodes.
- Any TROUBLE ends `peebee-try`, so nobody sees what the *next* jump does (bug 2).
- `--press` puts all goals out at once; only `--hurry` with slow blocks on a *fresh* helper gives bug 5, and there is no film with an index in the test.

## 2. Draft 3: contradictions and gaps
1. Rule 5 says "exactly one of final, END, TROUBLE", then "the last picture, then END". Write: exactly one of final or TROUBLE; END is extra.
2. Goal before the first picture: not said (bug 1). A film without pictures: not said.
3. `NEED` "from here on" against "each HAVE has one BACK": who holds what is read ahead? Not said, and both sides guessed differently (bug 4). A helper may hold at most 2 blocks per cursor.
4. "Newest replaces older" against rule 7: name it per mode. Exact replaces all; glance never stops a glance.
5. Interrupting: round 2's no. 18 (opening and index aren't interrupted) must come back as a rule.
6. "Largest time at or before the goal, 1 ms tolerance": the helper has none (`helper.c:220`), the core has. One place.
7. The end of a helper: who ends first, and that waiting messages are read first (bug 7). How many deaths until we give up: not said anywhere.
8. Sizes: no number for the picture pool. 4 slots of 1080p are 12 MB, of 8K 10 bit 400 MB. Shape by film: the size is known only after `KIND`, but the memory is made before the start. Either send OPEN twice, or a second message with the picture memory's cut. **This changes the joint: decide it now.**
9. Graphics chip: `film.h` has no NV12/P010 layout and "no descriptors", yet it is to be frozen. Add layouts 4 (NV12) and 5 (P010, value in the *upper* bits; `screen_row` reads the lower). Copy out of the chip first; sharing its memory is a later version.
10. The limits (2 s without sending, 10,000 a second, 300 ms) are written in no code yet. Give them to Siskin as a list.

## 3. Real films: the order of work
Measured: demanding 1080p first 65 to 90 ms, exact about 310/590 even with two threads and left-out pictures. k5's keyframes are large and synthetic, and this is a 2.1 GHz server core: the owner's laptop is probably 1.5 to 3 times faster [A]. **Nobody has measured his machine. That is the first job, not the fourth.**

1. **Self-test for the owner, this week** (below): decides whether the chip is urgent.
2. **Snap for the slider.** `GOAL` has the mode, the helper ignores it. In a 2 h film a dot is 5.9 s, so the keyframe *is* the answer with keyframes each 5 s: 310 ms become 70 to 90. Largest gain, least code.
3. **Two decoder threads and leaving out pictures nobody refers to**: exact 529 to 313 (middle) measured, 0 wrong. `helper.c:158` has one thread.
4. **Slider's little picture stays up until the first real one is there**, in its bubble as in Jellyfin. Don't blow the sheet up to the whole window: 320 points wide and up to 10 s off, it flashes a wrong place. Never count it as "first picture".
5. **Decode on press**, second lane. It hides 60 to 100 ms: nearly all of a keyframe, but a quarter of an exact jump here. After 2 and 3, because with snap it makes the slider feel instant.
6. **Chip**, in parallel by one person from now, but not in the way of the release for 1080p. For 4K HEVC 10 bit it is needed: say so to the owner now.
Report against mpv on the *same film and machine*: mpv pays the same decoding, so "faster than mpv" can be kept even where 70/120 can't.

### VA-API without a GPU
- **Two helpers, one source:** `peebee-film` (static, no driver) and `peebee-film-chip` (linked to the system's libva). FFmpeg links libva directly [R: `configure:7678`], so one program would not start where it is missing. The driver opens files, `/dev/dri`, threads and memory of its own: it can't live in rule 11's sandbox. If the chip helper dies or says TROUBLE once: the plain one, same goal, for the rest of the film. This fallback is testable here to the last line.
- **Copy first:** `av_hwframe_transfer_data` into our slot as NV12/P010. No new message, no Wayland question.
- **Level 1, here, every change:** a false driver of our own, `LIBVA_DRIVER_NAME=peebeefake` (about 500 lines): accepts surfaces and buffers, "decodes" by filling the surface with the picture's number, copies out with padded strides. From a seed: any call fails, hangs, is slow, gives fewer surfaces, or the process dies. Finds our lifetime, stride, fallback and hang bugs, which are most of them. It doesn't prove pixels.
- **Level 2:** Chromium has a fake libva driver for tests (`media/gpu/vaapi/test/fake_libva_driver`, chosen by `LIBVA_DRIVER_NAME`). Its page doesn't say which codecs it decodes; at least VP8 by name of a commit. Look for one hour, don't count on it for H.264. This machine has libva but no headers and no `/dev/dri`.
- **Level 3: `peebee --check-video`**, run once by the owner, 60 s, and again when something changes. It makes a text file that he can read before he sends it: processor and cores; X11 or Wayland; refresh; driver and profiles as `vainfo` gives; for each of 6 small films shipped with it (H.264 with B, open GOP, interlaced; HEVC 8 and 10 bit; VP9; AV1): ms a picture, first, exact, copy out, by processor and by chip, and **hash equal to software: yes/no** (these codecs are exact by their standard, so any difference is a bug). 200 random jumps each, 50 kills in the middle. No titles, names, addresses or paths.
- The AMD server can run the same file without a window (`renderD128`): a second driver for free.
- Default stays "off" until his file says all hashes are equal; then on for that driver.

## 4. What will most likely go wrong next
1. **Everyone builds on a helper that passes only the false film.** Guard: one script today, real helper through `peebee-try`, 8 films of 512 x 16 with drawn numbers (plain, sound first, open GOP, Matroska with sound, fragments, TS, damaged, picture late), 300 jumps each and always 0, last, last + 1. About 5 s. I made four of them in `/tmp/player/r3/f/d*`. No merge to the branch without it.
2. **The joint is frozen with gaps** (sizes, NV12, who holds blocks, end of a helper), and seven people work around them. Guard: section 2 as ten lines in `film.h`, agreed by Pipit and Siskin, before "frozen" is said; every rule with the name of its test.
3. **Speed gets tuned to the easy film on a busy 2-core machine, and the owner's laptop says something else.** Guard: his `--check-video` file this week; k5 beside direct.mp4 in every table; one lock file for measuring; report *counts* (blocks read, messages, pictures decoded a jump), which don't depend on load. Counts alone would have shown bugs 4 and 5.

Not checked: sound branch, server branch, Wayland, anything with a chip; `screen.inc` only as far as it touches the joint. I read round 2 after my own list; nos. 11 and 18 there say the same as bugs 8 and 5 here, which the code now has.
