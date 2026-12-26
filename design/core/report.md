# Playback core: design

Marks: **[V]** read in source or measured (by the brief, or by me with ffprobe), **[D]** derived from such numbers, **[A]** assumed.
No benchmark of my own was run (`BENCH_OK` was absent). `mpv:` means /tmp/mpvsrc/mpv. Times in ms.

## 1. The design in ten lines

1. **One sparse copy of the file in memory** (blocks of 256 KB) below libavformat, and **no packet queues** above it. A jump inside what is
   held is `av_seek_frame` plus reading memory. This replaces most of what mpv's 5,066-line `demux.c` does.
2. Two independent readers (an `AVFormatContext` each) over that memory: picture and sound. Each decoder thread pulls its own packets.
3. **One goal, not a queue of jumps:** a record that the newest jump overwrites. All work carries its number.
4. After a jump the keyframe is shown first, from the same decoder that then runs on to the exact picture.
5. **Snap:** where one dot of the slider is several seconds wide, the nearest keyframe *is* the exact answer, with no run-up at all.
6. **Echo:** small copies (960x540, 4 a second) of what was just played, so a short jump back shows the right moment at once.
7. In a recording our server says at which byte the keyframe lies. MP4 and Matroska need no help, because their index comes with the file.
8. Pressing the slider already fetches and decodes. Letting go only shows it.
9. While an arrow key is held: keyframes only, the next three places fetched ahead. The exact picture comes after the last press.
10. FFmpeg runs outside the app's process (the "stable" reviewer's subject). The core needs only a goal going in and pictures and sound coming out.

## 2. What mpv does, and what we take

| mpv | Where [V] | Us |
|---|---|---|
| Packets kept per stream in linked lists, with an index entry at most every 1 s, several ranges, joining of ranges | `demux.c:319-390`, `1787-1960`, `3869-4055` | **Not needed.** mpv must handle pipes, live streams and demuxers that hide the bytes. We always have byte ranges or fixed pieces |
| Back buffer 50 MB, forward 150 MB, unused forward room is lent to the back | `demux.c:140-143`, `2464-2490` | Take the lending, as one budget |
| Track switch: a "refresh seek" that throws away and reads again, because packets of unselected tracks aren't kept | `demux.c:4181-4250` | Not needed: all tracks' bytes are in memory. Only the sound reader seeks |
| Reads run without the lock and can be interrupted | `demux.c:2400-2425`, `demux_lavf.c:978` | Take. But never interrupt opening, or the first read of Matroska's index (section 4) |
| Queued jumps are merged: relative ones add up, an absolute one replaces | `playloop.c:457-497` | Adding up exists already (`App.jump` moves `player.at` at once). Replacing is our goal record |
| With a key held, up to 0.3 s is given to finish a picture before the next jump | `playloop.c:500-527` | Take the idea, better: one keyframe in work, one goal waiting (section 5.3) |
| Exact seek: pictures nothing depends on are skipped before the target (`AVDISCARD_NONREF`), 5 ms tolerance, the last picture kept in case the film ends first | `f_decoder_wrapper.c:1019`, `vd_lavc.c:1195`, `video.c:517,572-603` | Take all three |
| Absolute jumps are exact, relative ones go to keyframes (`hr-seek=default`) | `playloop.c:338-341`, `options.c:1053` | Ours are all exact, with the snap below. Jellyfin's 10 s are 10 s |
| `avformat_find_stream_info` is skipped for MP4 and Matroska | `demux_lavf.c:189-190,1625` | Take: it saves decoding at the start |
| Sound and picture both ready, then start together | `playloop.c:1158-1190` | Take, but the picture is shown before the sound is ready |
| Decoder is flushed, not reopened; hardware failure replays the last packets in software | `vd_lavc.c:904`, `1330-1360` | Take. Replaying is simply seeking again from memory |
| Resume after a stall once 1 s is there | `options.c:1066` | Take |
| Backward playback, timeline segments, cache on disk, discs, live streams, PCM and timestamp repairs | many | Leave out |

## 3. Findings about today that change the plan

- Every jump kills and starts two ffmpegs, and a recording also decodes a 10 s run-up (`player.blood`, `RUN_UP`) [V]. That is the 674/2119.
- **Our Linux app hardly uses HLS.** `CAN` in `main.blood` names no containers or codecs, so `plays()` in `server/pick.blood` says "direct" for all [V].
  So "repacked" and "encoded" in the native column of `jump.mjs` are MKV and AVI played as files [D; not traced on a running server]. HLS only
  remains after a failure, for a second sound track (`IsSecondaryAudio`) or over a rate limit. With our own player the second-sound condition can go.
  **So file and recording come first, and HLS can go through libavformat in version 1.**
- **The test film is kind to decoders:** constrained baseline, 1 reference, no B-pictures, a keyframe every 4 s, 134 KB per keyframe, 4 MB per 4 s [V].
  mpv's skipping gains nothing there. Real films (High, CABAC, B-pictures, up to 10 s between keyframes) take perhaps 2 to 3 times longer per
  picture [A]. The benchmark needs one such film of 2 h, or we tune for the wrong thing.
- **`jump.mjs` accepts any picture within 1 s** (`Math.abs(s.second - to) <= 1`) [V]. "First" and "exact" need separate measures with frame numbers.
- Decoding costs about 1.17 ms a picture: 56 ms for the 48 pictures of half a gap, from 66 ms in all minus 10 [D, an upper bound].

## 4. Parts

```
window thread          fetch thread              picture thread              sound thread
Film (state machine)   HTTP ranges, 1 busy +     reader V -> decoder ->      reader A -> decoder ->
 writes Goal           1 spare warm connection   Shown queue (4) + echo      speed filter -> ring to device
 shows newest valid    fills Store               waits in Store.read         waits in Store.read
```
FFmpeg's own decoder threads come on top. No demux thread, and nothing polls: all wait on one condition each, and the window on its socket as today.

```
Goal   { serial, at, slack, mode: Exact | Glance | Scout, sound_track, rate, going }   one record under a mutex, serial also atomic
Store  { size, blocks: Map<index, Block>, cursors: [V, A], budget, tag (ETag) }        Block { bytes, have, used }
Shot   { serial, pts, kind: Echo | Key | Exact, picture }                              from a fixed pool, given back by the window
Marks  Vec<{ time, byte }>  sorted; learned keyframes of a file without an index
```

**Store.** `read(cursor, at, n, serial)` returns bytes, or waits, or says "interrupted". The fetcher serves the cursor with the least film ahead, so a badly
interleaved MP4 with sound far from the picture works too. Reads are open-ended ranges, taken as they arrive: today's relay waits for whole parts
of 128 KB and more (`relay.blood`). Blood's client has a `BodyHandle` for that [V that it exists, not tried]. A block that is half here on a jump is kept.
Eviction: what is farthest from the cursors, behind before ahead. The file's index is parsed once by libavformat and need not stay.

**Budget:** bytes 128 MB, at least 10 s ahead for 4K at 80 Mbit/s (100 MB), up to 256 MB if the computer has 8 GB or more. Ahead: 30 s, or 60% of the budget.
| | 1080p, 8 bit, software | 4K, 10 bit, chip |
|---|---|---|
| one picture (4:2:0) | 3.1 MB | 24.9 MB |
| store | 128 | 192 |
| ready pictures (4 + 1 shown) | 16 | 125, on the chip |
| decoder's own (about 8 / 12) | 25 | 300, on the chip |
| echo, 12 s x 4 at 960x540 (0.78 MB) | 37 | 37 |
| libavformat's index, twice, 2 h film [A] | 10 to 30 | 10 to 30 |
| **sum** | **about 230 MB** | **about 250 MB + 425 on the chip** |

**Decoded pictures behind:** none in full size. 3 s are 224 MB at 1080p24 and 1.8 GB at 4K24. Hence the echo. Making it costs 1 to 2 ms, 4 times a second [A].

**States** (window thread, as `Film.step` today):
`Off -> Opening -> Seeking -> Ready -> Rolling <-> Paused`, `Rolling -> Starved -> Rolling`, `-> Ended`, `-> Failed`. A jump from any state after
`Opening` goes to `Seeking`. `Seeking` ends when the exact (or snapped) picture is up, then the sound starts at that picture's time. Paused: no sound, same
pictures. While seeking the reported position is the goal, never an older one.

**Newest jump wins**, guaranteed by four rules:
1. Only the window thread writes `Goal`, and `serial` only grows. There is no queue in which an old jump could wait.
2. Workers compare `serial` before each packet, after each picture, and in each wait of `Store.read`. So they are late by one picture at most.
3. Each `Shot` and each piece of sound has its `serial`. The window drops all but `serial == goal.serial`. One exception: while a key is held, a keyframe
   of an older jump may be shown if it is newer than what is on screen. The shown serial never goes back.
4. A picture carries its own `pts` from the decoder. `Exact` is only accepted if it is the last one at or before the goal (tolerance 5 ms), or the film's last.

**Traps** to handle from the start:
- Interrupting libavformat while it opens, or in the first Matroska seek (which reads the index), leaves half an index. Those run to the end or the reader is made anew.
- After an interruption clear `pb->error` and `pb->eof_reached`, then seek.
- MP4's index is in decoding time: if the first picture comes out later than the goal, go one keyframe back, once.
- Open GOPs: drop pictures marked corrupt after a seek. No picture after 300 packets: next keyframe, then `Failed`, and the app asks for a conversion as today.
- Frame threads delay the first picture by threads - 1 packets, B-pictures by a few more. For a lone keyframe: send it, drain, flush.

## 5. What happens, step by step

`S` = putting it on the screen plus seeing it. Today that is 65 + 30. **Everything below assumes S = 22 middle, 35 slow**, which is the picture reviewer's job.
Without it none of the new targets can be met here, whatever the core does. Columns count from the press, on the test film, two cores.

**5.1 A jump inside what is held**
| ms | |
|---|---|
| 0 to 1 | goal written, threads wake, sound faded out over 5 ms and dropped |
| 1 | if the echo has a picture within 1/8 s: hand it over. **On screen at about 23** |
| 1 to 3 | decoder flushed, reader seeks in memory, reads the keyframe |
| 12 | keyframe decoded. Shown only if there was no echo and the exact one is more than 40 ms away, else it only flickers. **On screen at about 34** |
| 12 to 59 | runs on, 48 pictures on average, without converting or copying them |
| 59 | **exact on screen at about 81, slow about 145** |
| +10 to 20 | sound decoded from a little before (Opus needs 80 ms run-up), starts with the picture |

A goal a little ahead of the picture being decoded, with no keyframe in between: don't seek, just run on.

**5.2 Outside it.** The same, plus the fetch. The busy connection is closed if more than 256 KB are still to come, and the warm spare asks from the keyframe's byte:
one round trip instead of two or three (TCP, TLS). Here 1 to 3 ms, so first about 36 and exact about 83/147. Over 30 ms and 50 Mbit/s: 30 + 22 (134 KB) + 10 + S, about 85 first.
The rest of the gap streams while decoding. If the next need is less than about 0.3 s of download away, keep the connection and read on.

**5.3 Holding an arrow key.** `player.at` adds up, each repeat replaces the goal, mode `Glance`. The picture thread decodes one keyframe (about 10), finishes it even if a newer
goal came, then takes the newest: so something always moves. Slower than 300 ms: it is dropped. The fetcher asks for the keyframes of the next three places at once,
since direction and step are known; MP4's index even says their size. No sound. 150 ms after the last repeat, or on key-up, the goal becomes `Exact`.
Per picture: 1 + 2 + 10 + screen. **A picture every 50 ms holds if putting it up takes under 30.** Two repeats may share a keyframe: then nothing is redrawn.

**5.4 Dragging.** The film plays on until release (APP-760) and the sheets show the place, as now. On press, and when the pointer rests for 100 ms, the goal gets a
`Scout` place: fetch that keyframe's bytes, and from version 2 decode it with a second small decoder. On release it is there: first picture = S. The app hears of the press already
(`Msg.Drag` on `.Start`, `clients/app/player.blood:920`). A click takes about 80 to 100 ms from press to release [A], so most of the work is hidden from people. `jump.mjs` can't show this: it
releases at once.
**Snap:** the slider sends `slack` = half a dot of time. For 2 h on 1,230 dots that is 2.9 s, so with keyframes 4 to 5 s apart nearly every click lands on one: **exact = first = about 36,
decode run-up gone.** The place shown moves by less than half a dot. Keys, typed places, resume, and watching together have slack 0.

**5.5 3 s back:** 5.1 with an echo. Right moment to 1/8 s at half size at about 23, sharp and exact at about 81.

**5.6 Recording without an index.**
- *Our server:* `GET /Peebee/Videos/ID/Key?at=` gives `{time, byte, next}` of the last keyframe at or before the place. `Recording.after` in `server/keys.blood:500` already finds
  such spots and their byte (`Spot.at`); missing are "at or before" and keeping `Recording` per file. 5 to 15 ms from memory, 30 to 80 on a cold disk [A]. Then
  `AVSEEK_FLAG_BYTE`. Answers go into `Marks`, so each place is asked once, and the fetcher marks what flows by. First about 46, exact about 93/157.
- *Jellyfin, or a picture that isn't H.264* (`keys.blood` knows only that): the same narrowing down in the client, 2 to 4 small reads, one round trip each.
- Clock starting anew or no keyframe within 12 s: libavformat's own seek and a 10 s run-up, as now. Slow, but never wrong.

**5.7 End of film.** A goal past the last picture shows the last one (kept while running up). At end of data: drain, show the last at its time, `Ended` when sound and picture are both done.
The app decides if that was the end or a broken file (`NEARLY`, exists).

**5.8 Stall.** The store is empty, then ready pictures run out: `Starved`, sound paused at the same time, "waiting" shown after 0.5 s as today. Goes on with 1 s of film or the end. Behind it the
fetcher tries again from the same byte after 0.25, 0.5, 1, 2, then every 5 s, with `If-Range`: a changed file means open again at the place. 401 and 404 fail at once.
With 30 s ahead, a gap of under 30 s is never seen; today it is a few pictures. The server lets a signed-in reader pause for 2 h (`FILE_MS`) [V], so no pings.

**5.9 Speed.** Clock factor and the sound's filter change, about 50 ms of old sound in the device. No seek, no wait. Today the sound program starts again.
**5.10 Subtitles.** Text comes whole from the server as VTT: nothing in the core, no pause. **Sound track:** reader A seeks in memory to now, new decoder, faded in: 20 to 40 ms, the picture never stops.

**5.11 Play to first picture:** question to the server 2 to 5, first bytes 2, index 5 to 20, decoder 5, keyframe 10, S 22, page change [A] 20 to 40: **70 to 110.** An index at the file's end costs one more
round trip. The sound device opens beside it and never holds up the picture (today: up to 5 s, `SOUND_WAIT_NS`).

## 6. The owner's targets

| Target (on screen) | Design | Meets it? | What it takes |
|---|---|---|---|
| Loaded already 33/60 | about 23/36 by echo; exact 81/145 | **Yes for the right moment at half size. No for the exact picture** | S of 22/35. Exact in 33 would need every picture kept: 224 MB for 3 s of 1080p24. I advise against it |
| File: first 40 | about 36 | **Yes, narrowly** | S of 22; keyframe within 14 |
| File: exact 70/120 | 81/145; with snap 36 | **Not on this film. Yes on long films with the slider** (mpv: 99/182) | 0.95 ms a picture instead of 1.17. First measure pure decoding, since 1.17 includes other work. Else a graphics chip |
| Repacked: the same | the same if the piece exists; +100 to 150 [A] if the server must start ffmpeg | as above | The app plays these files directly, so it rarely matters |
| Recording: first 50 | about 46 | **Yes, narrowly** | server answers in 12 |
| Recording: exact 90/160, all come | 93/157 | **On the edge** | as above. "All come" by the fallback in 5.6 |
| Play to picture 150 | 70 to 110 | **Yes** | |
| Key held: every 50, last wins | about 13 + screen | **Yes** at 1080p | screen under 30. 4K HEVC in software: no (a keyframe alone is 60 to 100 [A]) |
| 4K60, none dropped | core gives 10 MB/s and 4 to 6 pictures (67 to 100 ms) of cushion | **Can't be shown here** | chip decoding without copies, and a real laptop |
| 10,000 jumps, none wrong | rules 1 to 4 | **Yes by design, to be proven** | the test reads serial and pts of what is shown, and the picture's own number |
| 10,000 damaged films | own process, limits per film | **Yes for the app** | the film may fail, the app not |
| 72 h without a leak | fixed pools, budgets | **To be proven** | a counter for each pool in the test log |

The two rows I would not promise: exact 70/120 on this film, and 4K60 before there is a laptop to try.

## 7. What only we can do

| Idea | Verdict |
|---|---|
| Snap to a keyframe by the slider's width | **Do it, version 1.** About 10 lines. mpv can't know why a place was chosen |
| Server says where a recording's keyframe is | **Do it, version 1.** Moves 2 to 4 round trips to the disk's side |
| Work begins on press | **Bytes in version 1, decoding in 2** |
| Fetching ahead while a key is held | **Version 2**, pays on slow connections only |
| Echo | **Version 1**, the only way to 33/60 |
| Keyframe index sent up front for MP4 and Matroska | **No.** The file brings it, and libavformat needs its own anyway |
| HLS pieces fetched without libavformat's demuxer | **Later.** 67 against 66 ms in the brief: no gain in a jump. It would save a 2 MB playlist (DIFF-1971) and allow cancelling well |
| Server sends an encoded piece while ffmpeg still makes it | **Later**, worthwhile for the web too: a cold jump wouldn't wait for the whole second. Numbers unknown |
| New prefetch hints to the server | **No.** A normal range request is the hint. Never for HLS during a drag: `Media.want` ends the running ffmpeg for a far piece |
| Preview sheets during drags | Exists, stays |

All of it falls back on a real Jellyfin: no `/Peebee/` answer means the client's own search. Jellyfin's apps notice nothing.

## 8. Order of work

**Version 1a, already ahead of today's numbers:** Store with one connection, reader V and A, software decoder, Goal, exact seek with the keyframe first, snap, HLS through
libavformat with its files opened through our Store (`io_open`). Token stays inside, so `relay.blood` goes away. Expected in memory: near and file about 12 first and 60/110 exact, against 350 to 407 on screen today. Even
with today's slow screen path (95) that is about **155/205 instead of 407/512**.
**1b:** the server's keyframe answer, echo, bytes on press. **2:** scout decoder, spare connection, chip decoding, fetching ahead. **3:** pieces directly, growing pieces.
Rough size: core 900 to 1,300 lines, of which C 400 to 600 [A].

**Measure before building the rest** (half a day, needs `BENCH_OK`): pure decoding per picture with 1, 2 and 3 threads; two readers' memory on a 2 h MP4; `av_seek_frame` over memory in all four kinds; the same on a High-profile film.

**End-to-end tests the core needs:** 10,000 random jumps, checked by the frame number in the picture against the goal; 30 jumps in 1 s and only the last stays; jumps while the server is cut off, slow, or answers late;
sound and picture after each jump within 40 ms; a changed file; last second; clock starting anew; open GOP; MP4 with far-apart tracks and index at the end.

## 9. Risks

1. **The screen path decides the result.** With 95 ms for S no core meets one of the new targets. *Do first or at the same time.*
2. **Exact pictures depend on the film.** 10 s between keyframes in CABAC: 300 to 600 ms in software on two cores [A], in any player. Snap, first keyframe and chip soften it. Don't promise 70/120 for all films.
3. **No packet queues is a bet.** Two indexes in memory, and demuxers that dislike being interrupted. If it fails, a small packet list goes above the Store; nothing else changes. The half-day measurement shows it early.
4. A keyframe and then another picture may look like a flicker. The 40 ms rule is a guess, to be judged by eye. A half-size echo likewise.
5. FFmpeg 6.1, 7.1 and 8 differ in structure layouts: the shim must be built for each, or only use accessors (`avformat_index_get_entry` is public).
6. `keys.blood` on the server was written for cutting, H.264 only, and gives up after 500 ms. It must run off the main thread and with a time limit.
