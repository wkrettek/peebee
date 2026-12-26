# Hostile review of PLAN.md: speed and simplicity
Marks: **[M]** measured by an earlier report or the brief (I measured nothing), **[R]** read by me in source, **[C]** calculated, **[A]** assumed.
`ff/` = `/tmp/player/r2/trial/src/ffmpeg-8.1.4/libavcodec/`. Times in ms, middle / 1 in 20. S = picture in memory until seen.

## 0. Verdict
- On today's test film: first pictures are reachable; exact 70/120 is not, by about 10 (middle) and 18 to 53 ms (1 in 20). On a real film (CABAC, B-pictures, 5 to 10 s between keyframes) exact is off by a factor of 2 to 6. On a 30 ms line even *first* is off by a factor of 3 to 4.
- The plan holds no measure that shortens the run-up. The three that do (decode on press, leave out unneeded pictures, take a picture from its slot instead of FFmpeg's output queue) are missing, or "later".
- The joint as drafted is per block and per picture in the slowest way. Fix it before seven people build on it.

## 1. The benchmark film hides the problem [R]
`/tmp/peebee-jumps/direct.mp4`, x264 options inside: `cabac=0 deblock=0 bframes=0 ref=1 keyint=96 scenecut=0`, Constrained Baseline.
- No loop filter, no B-pictures: leaving either out gains **exactly 0** there, and 35 to 40% of the run-up on real films [C]. Tuning on this film would throw away the best decoder idea.
- 4 minutes on about 1,230 dots = 0.2 s a dot: **snap never fires**. In a 2 h film a dot is 5.9 s: with a keyframe each 5 s it always fires, with 10 s about 59% [C].
- A's new films are 20 s at 360p: right for correctness, wrong for speed.
- **Needed:** one 1080p High film (medium, 3 B, 3 refs, keyint 240, scenecut on, about 8 Mbit/s), 10 min encoded once and joined by copying to 2 h; the same as TS with open GOP. Report both films; the owner's row is the real one.
- Numbers drawn in the picture can't see a *spoilt* picture (drift, missing filter). `peebee-try` must also compare a hash of the exact picture with ffmpeg's `framemd5`.

## 2. The exact picture, taken apart (test film, file, bytes here)
| step | ms | in the plan? |
|---|---|---|
| Press, X, app awake, `GOAL`, helper awake | 1 to 1.5, but 3 to 6 if decoder threads hold both cores [A] | no |
| Flush: waits for every picture in work (`ff_thread_flush` parks all threads) [R] | 0 at rest; up to 3 pictures while a jump runs: 3 to 4 test film, 10 real, 100+ in 4K HEVC [C] | no |
| Seek and read in memory | 1 [A] | yes |
| Run-up: 48.5 pictures, 92 at 1 in 20, x 1.17 [M upper bound] | 57 / 108 | not stated |
| Drawing the *first* picture meanwhile: converting, 8 MB copies, llvmpipe, X: 12 to 18 ms of one core | +6 to 9 on two cores [C] | **no, and it comes out of the same two cores** |
| S with one flat bar on top | 14/21 [M]. Real controls (text, slider, sheet) cost more [A] | taken as final |
| **Sum** | **about 80 / 138** [C]. From the brief's in-memory 66/152: 80/173 | target 70/120 |

The in-memory 1 in 20 is 152, but my line gives 110. **40 ms are unexplained.** Find them first (scheduling? file reads? the busy machine?): it is the largest single step in that row.

### Real films, two cores, software [C from A: 3 ms a picture 1080p H.264 High, 15 ms 4K HEVC 10 bit; keyframe 25 and 100]
| | first | exact now | + leave out | + also decode on press (80 ms held) | snap (2 h, slider) |
|---|---|---|---|---|---|
| 5 s gap | 42 to 52 | 220/380 | 150/245 | 70/165 | = first |
| 10 s gap | 42 to 52 | 400/720 | 255/445 | 175/365 | = first, 59% |
| 4K HEVC, 5 s | 115 to 160 | 950/1,800 | 600/1,100 | no help worth naming | = first |

### Three missing changes
**(a) Leave out pictures nobody refers to** (`skip_frame = AVDISCARD_NONREF` before the goal).
- H.264 drops units with `ref_idc == 0` (`ff/h264dec.c:626`), MPEG-2 B-pictures (`mpeg12dec.c:2475`), HEVC the `_N` types (`hevc/hevcdec.c:3796`) [R]. The setting reaches a frame thread with each packet (`pthread_frame.c:487`), so it can change per packet [R].
- **Trap 1:** the core report says "take" mpv's rule. mpv leaves out all with `pts < start - 5 ms` (`f_decoder_wrapper.c`) [R] and shows the first picture *at or after* the goal. Ours is the last *at or before*. Copied as it is, it **drops the very picture we want** whenever that is a B-picture. Right rule: read packets ahead until `dts > goal`, take G = the largest pts <= goal, leave out only pts < G.
- **Trap 2:** HEVC `_N` means "not referred to in the same temporal layer". FFmpeg doesn't look at the layer [R]. With temporal layers a higher picture may need it. Turn it off if `sps_max_sub_layers > 1`, and add such a film.
- **Trap 3:** AV1: libdav1d reads `skip_frame` only on opening (`libdav1d.c:246`) [R]. VP9: I found no use of it [R]. No gain there; don't pretend.
- **Trap 4:** set it, send, receive until EAGAIN, only then change it, or a waiting packet gets the wrong setting.
- Gain about 40% of the run-up on real films, 0 on ours. About 30 lines. Risk medium, caught by hashes.

**(b) Take first and exact picture from their slot, not from the output queue.** FFmpeg holds pictures back twice: until all threads have work (`pthread_frame.c:600`, 3 threads on 2 cores), and until more than `has_b_frames` pictures wait (`h264_slice.c:1361`) [R]. For the keyframe of an ordinary x264 film that is 2 more pictures and up to 2 more packets: +8 to 12 ms [C], and on a slow line the time to *fetch* them. After the goal the same again.
- FFmpeg 8 has the answer: `avcodec_receive_frame_flags(..., AV_CODEC_RECEIVE_FRAME_FLAG_SYNCHRONOUS)` waits for the submitted pictures (`pthread_frame.c:585`) [R]. When it comes back, frame or EAGAIN, the picture of that packet is complete **in our own `get_buffer2` slot**. Show the slot. The decoder runs on; no flush, no second decode.
- The core report's "send, drain, flush" for a lone keyframe contradicts the plan's point 3: after a flush the same decoder can't run on.
- Use the flag only after the keyframe and after G: on each packet it would end the parallel work.
- The queue also filters: then we ourselves must refuse pictures before a recovery point, with decoder errors, or only one field of a pair, and apply crop. In all those cases fall back to the queue.
- Gain 8 to 12 for first, about 10 for exact on films with B-pictures; on the test film a few ms. About 40 lines. Risk medium. **Prove it with hashes on day 1**: I read this, I didn't run it.

**(c) Decode on press, not "later".** The slider jumps on *release* (`clients/app/player.blood:922`, `.End => Msg.Jump`) [R]. A person holds 60 to 120 ms [A]. That is the whole run-up of the test film, and a third to a half of a real one.
- The film plays on until release, so it needs a **second lane** (own `AVFormatContext` + `AVCodecContext`, same code). On release the lanes swap. That also removes the flush wait: the old lane is flushed when nobody waits.
- One more field in `GOAL`: `show = 0/1`; release sends `SHOW run`. If the pointer moves on, the goal is replaced after 50 ms of rest. Only one run-up at a time.
- Gain **60 to 100 ms on every slider jump, first and exact, on every film and line**. Cost: 25 to 40 MB, about 80 lines, one wasted run-up per drag. Risk low.
- Honesty: report cold (press and release at once) *and* 80 ms held, always side by side, clock from the release. Never only the second. Keys act on key-down: nothing to win there.

### Ideas weighed and refused, or for later
| Idea | Gain | Why not (now) |
|---|---|---|
| No loop filter in the run-up | 15 to 25% [A] | **Wrong pictures.** The filter is inside the loop: later pictures copy from unfiltered ones, and the error grows until the next keyframe. Only `NONREF` is exact, and (a) already leaves those out: gain 0 |
| No loop filter for a keyframe while a key is held | 1 to 3 | Spoils the references, so a lane of its own. Not worth it |
| Low resolution (`lowres`) | | Not in FFmpeg's H.264 and HEVC decoders |
| Run-up in parallel pieces | | One group of pictures is a chain. Frame threads are all there is; 3 threads for 2 cores is right, measure 2 |
| Decoded group kept backwards | exact at S for short jumps back | 75 MB for each second of 1080p24. No |
| Echo at half size | right moment at S | Loaded already: keyframe path is 27/40 [C], so 33/60 holds **without it**. Cut |
| After a key press, lane 2 prepares the next +10 s or -10 s | exact at about 16/25 from the second press on | Good, 20 lines once lanes exist. Costs a run-up each time. After the first release |
| Skip the first picture when exact is near | exact 6 to 9 sooner, no flicker | **Do it:** if the pictures left x the time per picture < 30 ms, don't send the keyframe |

## 3. First picture
Test film: 1.5 + 1 + 10 + S 14/21 = **27/40** in memory, 29/42 from localhost [C]. Reachable. Real film: keyframe 25 to 30 ms (one slice, one thread, whatever the number of cores [A]) + S = 43/60, and +10 without (b).
- **The 12 ms wait is set at the worst place.** The keyframe arrives 11 to 14 ms after the press here, 28 on real films. So the wait expires about half the time, or always; then the controls are drawn (8 to 14 on the copy route, 50 on the old one) and the picture queues behind them: 12 + 14 + 14 = 40 instead of 27. **Wait for the picture, at most 50 ms**, then draw once. Nobody sees a slider 50 ms late. One number; saves 10 to 14 ms.
- **Priority:** decoder threads at the same priority as the window can delay each of the 5 to 6 wake-ups of a jump by a scheduler slice (about 3 ms) [A]. `setpriority(+5)` in the helper: one line, no rights needed. Expect 2 to 5 ms at 1 in 20. Measure.
- "1 copy per picture" is false for the chosen route: convert, staging, window buffer, X server = 4 by the picture report's own table [R]. Count bytes the *app* touches, or the count fails on its first day.

## 4. Bytes and lines
- **Localhost:** one request 0.3 to 1 ms [A]. 4 MB from keyframe to goal = 16 blocks. If each `NEED` means one request: 5 to 16 ms here, **480 ms on a 30 ms line** [C]. The draft says `NEED = cursor, block N` and nothing about going on. That is the bug everybody will build.
- **`NEED(from byte)` must mean "from here on, until I say otherwise"**, and `HAVE` must give *bytes so far*, not a whole block. A 134 KB keyframe touches 1.5 blocks: 390 KB before it can start; at 50 Mbit/s that is **about 40 ms for nothing** [C]. Ask from the exact byte.
- **Not counted by anyone: TCP's slow start.** About 14.6 KB in the first round, doubling: 134 KB take 4 rounds = **120 ms on a 30 ms line**, not the core report's 30 + 22 [C]. `tcp_slow_start_after_idle` is 1 here [R], so a warm idle connection starts small again; it only saves the handshake (30, with TLS 60 or more). First over such a line: 120 + 10 + 14 = **about 145, cold connection 175 to 205**. No protocol of ours repairs this; **asking on press or on a resting pointer (100 ms) does.**
- An open-ended answer can only be stopped by closing its connection, so *each* jump then pays the handshake. Cheaper: parts of about 0.25 s, one after another, as `relay.blood` sizes them today [R], on two connections in turn. A jump takes the free one; the other finishes its part.
- **Recording:** `Key` and then a range are 2 round trips, though the plan counts 1. Make it one: a parameter on the film's own address (`peebeeAt=µs`) that answers 206 from the keyframe's byte; `Content-Range` says where. Without our server it is ignored. Saves 1 round trip and an endpoint. Gain of the server's help itself: about 70 ms here (81 against 10 first [M]).
- **`keys.blood` doesn't understand real television** [R]: only IDR counts as a key (`kind`: 5). A recovery point gives `.Unsure`, and `serves` then fails the whole search. Only stream type 27, so no MPEG-2. DVB H.264 commonly has open GOPs without IDR [A]: these get no answer and the 10 s run-up. "All come at 50" is proven on our film only. Accept I-pictures with a recovery point of 0.
- "At or before" also means scanning back over a whole gap, 4 to 10 MB: 10 to 20 ms cached, 100 to 300 from a cold disk [A].
- **Play on a recording:** `avformat_find_stream_info` reads up to 5 MB or 5 s of film (`options_table.h:39`) [R]: 0.8 s on 50 Mbit/s. Cap it at 0.5 s / 1 MB, or take the codec from the server's answer. For MP4 and Matroska skip it, as mpv does.
- **Open the film when its page has stood for 300 ms**, not on Play: index and first keyframe are then there. Play to picture 150 becomes 40 to 60 [C]. Cost: 1 to 3 MB per page looked at.

## 5. Targets, honestly
| Target | Test film | Real 1080p film | 30 ms line | What decides |
|---|---|---|---|---|
| Loaded 33/60, first | yes, 27/40 | 43/60: narrowly missed | same | (b), wait rule |
| File first 40 | yes, 29 | 45 | no: 145; 45 to 65 if asked 100 ms before | press or hover fetch |
| File exact 70/120 | **no** cold, 80/138; about 20/55 with 80 ms held | **no** 150/245; 70/165 held; about 45 with snap | no | (a) (c) snap |
| Recording first 50 | yes, 40 | not with open GOP today | no | one request, recovery points |
| Recording exact 90/160 | middle barely, 1 in 20 no | no | no | same |
| Play 150 | yes | yes | only if opened on the page | |
| Key held, every 50 | yes, 27 | 40 to 50: on the edge | **no**, 120+ each | fetch 3 places ahead |
| 4K HEVC, software | keyframe alone 100 | never | | chip, snap |
| 4K60 | not provable here | | | a laptop |

A chip doesn't give exact 70/120 in 4K either: 60 pictures at 200 to 400 a second are 150 to 300 ms [A]. Tell the owner now.

## 6. What to cut or push back
| Cut or later | Why it costs nothing |
|---|---|
| Echo, `TRACK`, ALSA, tempo without pitch, bwdif, HDR, own Wayland surface, VA-API: not in the first piece | None changes the joint if `KIND`, `PICTURE` and `SOUND` have spare fields. Tempo, bwdif, track and sound must be there *before the old player goes* |
| Slots for film blocks with `HAVE`/`BACK` | One sparse `memfd` as large as the film; byte N lies at byte N. A shared bitmap (64 KB pieces) says what is here; throwing away = punching a hole; after copying a piece the helper checks the bit again. No slot table, no `BACK`, no reuse race. **[A, half an hour to prove: hole punching is refused under a write seal, so hand over a descriptor opened read-only.** If it fails, keep slots] |
| Sound reader opened with the film | Open it after the first picture: the index isn't parsed twice on two cores inside Play's 150 |
| `/Peebee/.../Key` as an endpoint of its own | Section 4 |
| Seccomp allow list, 72 film-hours, 1 million false messages in week one | Needed to ship, not to learn if it is fast. "No sockets, no files, memory limit" suffices to begin |
| "Seed gives the same run" | True only with the drawn decoder. With real frame threads the order changes. Say so, or people hunt ghosts |

Keep from day one: the helper process, run numbers, the copy route, snap, `peebee-try`.

## 7. Seven people on this joint: no, four at first
- **C and D can't work apart.** Everything open is *between* them: what `NEED` promises, who knows the keyframe, who decides exact, first or skip, who counts slots. Frozen by one side "in the first hour", with no jump having run through it, it will change daily.
- **B, D and E edit the same loop** (`clients/native/main.blood:185-300`) and D replaces `player.blood`. One owner for that file (D); B gives functions, E a package.
- **F has nothing true to attack** until messages settle, but can damage films against bare C from day 2. **E** needs D's clock; a tone goes only so far. **G** is small and alone.
- **Two cores:** seven builds and test runs make every number void (the 1 in 20 above may be just that). One lock file for measuring, one measurer at a time, or a second machine.

Order: **day 1 to 2:** A (eye, real film, mpv again) · B (copy route, wait rule, stand-in) · **C+D as one pair: a jump on a paused local file through helper, joint and window**, no sound, no network, light sandbox · G. **Then freeze `film.h`.** Then E, F, and C and D apart.

### To settle in `film.h` before anybody else starts
1. `NEED(byte)` goes on until replaced; `HAVE` in bytes; only the newest run's need counts.
2. Exact = packet with the largest pts <= goal, found from *packets*, in the helper. The last picture if the goal is past the end. Edit lists and start time taken off in one place, for picture and sound alike.
3. `GOAL` has `show`; `SHOW run`; two picture lanes; a new goal replaces a hidden one.
4. A picture slot is free only when the app gave it back **and** the decoder has let go: two counts, both in the helper.
5. `PICTURE` carries crop, field, damage; first and exact may be the same slot shown twice.
6. When the helper dies all slots are void at once, except the one on the screen, which the app holds by its own mapping.

## 8. Not verified
Nothing was run. Per-picture times for real films and 4K are assumptions and carry section 2's second table: measure those two numbers first. The slot reading in (b), the sparse memfd and the scheduler effect need one small trial each.
