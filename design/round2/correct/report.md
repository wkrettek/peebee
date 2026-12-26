# Correctness, races, hostile input: review of PLAN.md draft 2
**P** proven by a program here, **R** read in our source or the plan, **T** reasoned only. Programs in this folder: `os.c` (kernel), `joint.py` (every order of events for NEED/HAVE/BACK, 2 readers, 3 jumps), `held.py`, `trap/` (Blood). No FFmpeg headers or source are here, so statements about its inside are T.
`+` starts exact wording for the plan. "Missed by" names tests of the plan that would stay green.

**Verdict:** the shape (one goal, numbered work, helper, bytes in the app) is right. The message table isn't ready to be built: read literally it gives wrong bytes, a store that fills up, no way to return sound, no way to play HLS, and a sandbox promise that a plain sealed memfd breaks. All can be repaired in the table before `film.h` is merged.

## A. Must be fixed before `film.h`

**1. A film slot is overwritten while the other reader reads it. Wrong picture or sound. [P]**
Both readers need block 20 (normal: sound and picture lie together). HAVE 20 in slot 0 for V, HAVE 20 in slot 0 for A. V sends BACK 0. The app holds slot 0 for free and writes block 10 there while A reads. `joint.py` finds it in 16 steps. The decoder gets another place's bytes, with the right run number, so nothing notices.
+ "Each HAVE is a loan to one cursor, and is ended by exactly one BACK with the same loan number. A slot is free at zero loans."
Missed by: a store bigger than the film (all test films are under 128 MB!). *Test:* `peebee-try` with a store of 4 blocks, freed slots filled with noise; also 4 blocks in the nightly 10,000 jumps.

**2. Each cancelled wait can lose a slot; the film then stands still for good. [P]**
NEED 20; GOAL; the reader gives up; HAVE 20 arrives, belongs to an old run and is dropped. Nobody sends BACK. 512 slots are gone after 512 such jumps: a key held for 17 s on a slow line. `joint.py` ends in STUCK; with 1 and 2 both fixed all orders hold (23,208 and 16,666 states, given at least one slot per reader).
+ "A HAVE that nobody waits for is answered with BACK at once. A new NEED of a cursor replaces its older one; the app may leave the older unanswered."
Missed by: jumps on a fast line. *Test:* 2,000 jumps with every read delayed 50 ms, store of 4 blocks; loans must be 0 when idle.

**3. Sound can't be given back. [R]** The table has `FREE` for pictures and `BACK` for film; nothing tells the helper how much of the sound ring was read. Either it overwrites what isn't heard yet, or it stops after 1 s. Freeing it by GOAL is wrong too: the sound thread may be in the middle of a copy.
+ "SOUND places are counted from the helper's start and never go back. `HEARD` says up to which place the ring may be written again. A GOAL frees nothing."
*Test:* sound thread stopped for 3 s; recorded tones have no wrong second.

**4. Two blocking senders lock each other, and a hung helper freezes the window. [P]** 278 messages of 128 bytes fill one direction. If both sides send while neither reads, both stay for ever (`os.c` 1). If the app sends blocking, a stopped or hostile helper stops the *window*, and then no watchdog runs.
+ "The app never waits to send. GOAL is kept as one newest record until it fits; HAVE, FREE, BACK and HEARD are bounded by the loans. If nothing could be sent for 2 s, the helper is killed. In the helper one thread only reads the socket and never waits for a decoder, a slot or a send."
Missed by: SIGKILL tests. *Test:* **SIGSTOP** the helper during 60 presses a second: buttons answer within 100 ms.

**5. HLS doesn't fit the joint at all. [R]** `OPEN` has one size, NEED has only a block number. "Encoded by the server" is master + playlist + hundreds of pieces whose sizes are unknown until made. Addresses are longer than 128 bytes. Worse: **each line of our playlists contains `ApiKey=`** (`server/hls.blood:210`, `media.blood:309`), so handing over the raw playlist breaks "no sign-in token in the helper". The list of demuxers in the stable report has no `hls` either.
+ "Every NEED, HAVE, NONE names a `file` and a block. File 0 is the film, or for HLS a playlist that the app wrote itself, in which each address is replaced by a number. The app fetches only numbers in its own table, all below the film's own address, as `relay.blood` checks today. HAVE says how many bytes are valid and whether the file ends there."
FFmpeg's hls demuxer checks names and protocols of pieces (mpv sets `no_ext_picky`, `demux_lavf.c:180`): try names like `12.ts` in the first hour. [T]
*Test:* grep the helper's memory (`/proc/PID/mem`) and film memfd for the token; one server-encoded film in APP-3490.

**6. "Read-only" isn't. [P]** With a size-sealed memfd the helper maps the film writable and changes it; the next helper and the app inherit the poison. Handing over a read-only descriptor doesn't help: it was reopened for writing through `/proc/self/fd`. `F_SEAL_FUTURE_WRITE` after the app's own mapping holds in all three ways, and the app can still write.
+ "The app makes all memfds. Film: map writable, then seal SHRINK, GROW, FUTURE_WRITE, SEAL. Pictures and sound: SHRINK, GROW, SEAL, mapped read-only in the app."

**7. The check itself can end the app. [P]** Blood traps on overflow. `offset + stride * height` with a lying offset, and `time - goal` with the smallest i64, both ended a built program with 101.
+ "Each field is limited alone before any arithmetic: sizes to 8192x4320, stride to 65,536, offset to the pool, times to 0..1,000 h. One bad message, or one of another length, means: kill the helper, count a death." Not: ignore it. An ignored PICTURE leaks its slot.
Missed by: 1 million *random* messages rarely hold 2^64-1 beside otherwise valid fields. *Test:* valid messages with one field set to 0, 1, limit, limit+1, max, min; and in the wrong order (FREE'd twice, unknown loan, KIND after PICTURE).

**8. A helper that talks without end freezes the window. [T]** "Read until empty" in the window's thread never ends.
+ "At most 64 messages per round; more than 10,000 in a second is a death."
*Test:* the false helper sends 1 million good messages while the test presses Back.

**9. The sandbox is only half written down. [P]** With files closed by Landlock and NO_NEW_PRIVS, the helper still ended the app with `kill()`. (`process_vm_writev` was refused here; that depends on the system's settings.)
+ "seccomp list of allowed calls, on all threads. Refused by name: kill and tgkill except to itself, ptrace, process_vm_*, pidfd_*, socket, connect, sendmsg with descriptors, execve, clone without CLONE_THREAD, memory that is both writable and executable. Before exec: empty environment, and `close_range` leaves only stdin, stdout, stderr (all /dev/null), the socket and the memfds." The app reads without room for descriptors.
*Test:* a test build of the helper tries each, on all 4 systems; `/proc/PID/fd` and `environ` are listed.

**10. An older helper doesn't see its film close. [P]** Without close-on-exec, helper 2 inherits the app's end of helper 1's socket; closing it is never seen by helper 1. Same with a spare helper.
+ "All ends are close-on-exec. The app kills and reaps; end of socket and PDEATHSIG are only for when the app is dead. The helper is started by a thread that lives as long as the app" (else PDEATHSIG kills it: stable report, missing in the plan).
*Test:* two films in turn, helpers counted after each Stop, not only at the end.

## B. Wrong or stuck in ordinary use

**11. "Newest wins" starves a held key. [P, simulation]** If a newer GOAL stops the keyframe in work, then from 34 ms a keyframe on (4K, slow line, recording) 3 s of holding give **1** picture; finishing it gives 76 at 40 ms and 21 at 150 ms.
+ "A glance in work is finished, its reads included, unless it takes over 300 ms or an exact GOAL comes. Then the newest is taken."
Missed by: APP-3492 on a 360p local film. *Test:* the same with 60 ms added per read.

**12. A snapped answer is never accepted, or sound doesn't fit it. [R]** Point 2/3 accepts "the last picture at or before the goal". A snapped keyframe may lie after it, or up to seconds before: the state machine waits for an exact one for ever. And the sound reader went to the goal: up to half a dot (2.9 s in a 2 h film) of silence or skipped sound.
+ "The helper marks one picture per run as `final`. The app checks: exact, time <= goal; snap, |time - goal| <= slack. The final picture's time becomes the film's time, and sound starts there: in a snap the sound reader waits for the picture's choice." Without a picture in reach within slack: exact.
*Test:* APP-3493 after a slider jump in a 2 h film, not only after a key.

**13. Not every GOAL is answered. [T]** Two presses on the same keyframe, a goal behind the last picture, a film without pictures: no message is promised, so "waiting" stays.
+ "Each GOAL that isn't replaced ends with exactly one of: final PICTURE, END, TROUBLE. A goal behind the end gives the last picture as final, and then END."
*Test:* `peebee-try` asserts this for each run; goals at 0, last picture, length, length + 1 h.

**14. END and TROUBLE are too coarse. [R]** (a) END has no cursor: in `sound-short` the sound's end would end the film. (b) TROUBLE of run 5 "can't open" crosses GOAL 6, is dropped as old, and 6 is never answered. (c) NONE for a network fault makes libavformat see the end of the file: the film "ends", and within 10 s of its end it is marked as watched (`NEARLY`, `app/player.blood:296`).
+ "END names its cursor. TROUBLE has a scope, this run or the whole film; the second counts whatever its run. NONE only says: behind the end, or changed file. While the server is away NEED stays unanswered, and a waiting NEED stops the watchdog."
*Test:* server cut 5 s before the film's end; must not be watched.

**15. A track change can't be told from the old track. [R]** TRACK doesn't change `run`, so old and new language carry the same number. And TRACK made for place 10 together with GOAL 100 sends the sound to 10.
+ "`voice` grows with each GOAL and each TRACK and is in SOUND. GOAL also carries the sound track. TRACK carries the run it belongs to and is dropped if that isn't the newest."
*Test:* track change 0 to 50 ms before and after a jump; a different steady tone per track.

**16. After a death: numbers contradict. [R]** The stable report plays on from pictures that are ready; the plan shows only the newest run; the restart needs a new run. Same run: pictures come twice. New run: the ready ones vanish. And FREE for an old picture reaches the new helper, which overwrites a picture being drawn.
+ "A new helper gets a new picture and sound memfd; the old ones are unmapped after the last use. The film memfd stays, its loans end after the old process is reaped. Clock and sound stop at the last picture shown, everything waiting is dropped, and a new run goes there." (Simple; 500 ms allow it.) FREE names the picture's number, not its slot.
*Test:* APP-3496 at 20 random moments, also while paused and during a jump, watching for a number that goes back.

**17. The picture pool can lock up. [T, numbers calculated]** The decoder waits for a slot, the app waits for a picture. A legal 1080p level 5.1 film lets the decoder hold 17; the report's pools are 10 to 16 plus "what the codec holds", capped at 768 MB: at 8192x4320 10 bit that is 7 pictures, and 12 are needed.
+ "Asking for decoder memory never waits: without a free slot it is private memory, copied when the picture goes out. Only sending waits for a slot, and a GOAL ends that wait. The helper keeps its own reference until FREE" (a decoder may otherwise draw into a shown picture).
*Test:* H.264 with 16 references, 8K, and size changing in the middle, app holding 6.

**18. Interrupting a reader breaks it. [T]** A GOAL that stops opening or the first read of Matroska's index leaves half an index: later jumps land wrong or crawl. Known in the core report, missing in the plan. Same for a lone keyframe that was drained and flushed: the decoder has lost it.
+ "Opening and index reads aren't interrupted. A reader interrupted in a seek is reset, and made anew if its index was being read. After a flush the keyframe is sent again."
*Test:* index at the file's end, 30 jumps in the first 300 ms with slow reads, then 100 exact ones.

**19. Recordings that grow. [R]** The server compares `If-Range` with the file's time of change in whole seconds (`files.blood:145-150`). A growing file changes each second, so a retry gets **200 and the film from byte 0**; stored as block N that is garbage. The plan's "changed file: open again" would reopen on each retry. The table has no message for more bytes, and a last block may be half full.
+ "Only 206 with the asked start in Content-Range is stored; anything else closes. Longer, with the last 64 KB we hold unchanged: it grew, `GROWN`. Else another file: new store, new helper. Each answer is checked, not only retries. Bytes below `valid` never change; HAVE may come again with more." Blocks being filled are never evicted; a store belongs to one opening, so late answers can't enter the next film.
*Test:* `grow.ts` with the connection cut every second; and the file replaced by one of the same length.

**20. Clocks that leap give one place two times. [T]** The helper learns the leap in `jump.ts` by passing it. A jump over it, or a new helper, never saw it and counts differently.
+ "`KIND` gives the start time, and `SEAM` each leap (byte, old time, new time). The app keeps both and gives them to every new helper; before a jump over an unseen part, the time is marked as a guess and corrected."
*Test:* APP-3499 with a kill after the seam, and a jump over it as the *first* action.

**21. Two readers starve each other. [R/T]** On a slow line the picture's reading ahead takes all of it; and in HLS a sound reader that starts a little earlier asks for the piece before the picture's: `Media.want` (`server/media.blood:557`) kills the ffmpeg just started and starts another.
+ "A NEED goes before all reading ahead; between two, the one with less film ready. In HLS the sound asks first after a jump, or both wait for the earlier piece."
*Test:* line at 1.2 x the film's rate; ffmpeg starts counted: 1 per far jump.

**22. A late hint restarts the jump. [T]** If `Key?at=` answers after GOAL was sent, a second GOAL throws work away. A stale hint points behind the goal.
+ "Wait at most 15 ms for a hint; a later one is only remembered. The helper doesn't believe it: keyframe after the goal or over 12 s before: own search."

**23. Smaller.** Rounding: a resume place in ms can lie just below its own picture's time and give the one before; + "1 ms tolerance" in player and test alike (mpv: 5). `PICTURE` lacks pixel shape and turn, though television changes 4:3 to 16:9 in the middle. `KIND` lacks how many there are: + `READY`, at most 64 tracks. NaN in sound must be cleaned *after* copying out of shared memory. "Paused: 0 wake-ups" contradicts "stream always fed": cork it.
I expected SIGPIPE to end the app when the helper is dead. **It doesn't** for SEQPACKET here (kernel 6.18; STREAM does). Use MSG_NOSIGNAL anyway.

## C. Tests: what is blind today
- All films fit into the store, all lines are fast, all kills are SIGKILL. **Add to the nightly seeds: store of 4 blocks, 0 to 100 ms per read, SIGSTOP, socket buffer of 4 messages, noise in every freed slot.** That finds 1, 2, 3, 4, 11 and 16 by itself.
- `--clock fast` in a fixed order can't find races: let the seed choose the order in which waiting messages are taken.
- Keep `joint.py` beside `film.h` as the cheapest check when the table changes (2 s).

## D. The corrected table
Every message: `kind, version, run, ...`; fields that aren't used must be 0. `loan`, `picture`, `voice` are u64 and only grow. File descriptors are passed at start only.

| App to helper | |
|---|---|
| `OPEN` | size of file 0, or -1 for unknown; growing or not; kind (file, HLS); limits; known start time and seams |
| `GOAL` | run, voice, time, mode (exact, snap + slack, glance), sound track, byte hint or -1. Newest replaces |
| `TRACK` | run, voice, sound track, time. Dropped if run isn't the newest |
| `HAVE` | loan, cursor, file, block, slot, valid bytes, whether the file ends there. One BACK for each |
| `NONE` | cursor, file, block; behind the end, or changed. Never for a network fault |
| `GROWN` | file, new size |
| `FREE` | picture number. Once for each PICTURE, also for those of old runs |
| `HEARD` | place in the sound ring, counted from the helper's start |

| Helper to app | |
|---|---|
| `KIND` | one per track, at most 64: codec, language, size, pixel shape, turn, colour, length, start time |
| `READY` | opened; how many KIND there were; whether it can be jumped in |
| `NEED` | cursor, run, file, block. Replaces that cursor's older one |
| `BACK` | loan |
| `PICTURE` | run, picture number, slot, time, how long, offsets, strides, size, pixel shape, turn, layout, bits, colour; key, following or **final** (one per run; may also be key) |
| `SOUND` | run, voice, time, place (counted from the start), length |
| `SEAM` | byte, time before, time after |
| `END` | run, cursor |
| `TROUBLE` | scope (run, whole film), run, code from a fixed list |

Rules under the table: the app never waits to send; a bad message is a death; every GOAL not replaced gets one final PICTURE, END or TROUBLE; every loan and every picture is returned exactly once; new helper, new picture and sound memory.
Checked by search: only NEED, HAVE, BACK and GOAL. The rest of this table is reasoned.
