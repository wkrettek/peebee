## Draft 3: what two hostile reviews changed

23 faults in the joint, ten of them serious and six proven with small programs. The shape stays: one goal, numbered work, a helper per film, the bytes in the app. The reports and programs are on branch `player-design`, folder `design/round2/`. **Where this comment and the plan differ, this one counts.**

### Who does what, changed
- **Codex Pipit and Siskin are one pair until a jump works:** a paused local file, through helper, joint and window. Pipit writes `film.h` and the C side, Siskin the Blood side, on one branch (`issue-349-first-jump`). When it runs, `film.h` is frozen. Only Siskin edits `clients/native/main.blood` and `player.blood`; Robin and Merlin give him functions and a package.
- **Merlin** builds sound as a package of its own meanwhile (`open, write, flush, hold, delay`), fed with a tone and recorded from a null sink. Speed without changed pitch lives there too.
- **Codex-PB15** starts with damaged films against the bare C decoder with ASan, and turns `design/round2/correct/{os.c,joint.py}` into tests. The false helper follows when `film.h` is frozen.
- **Linnet, Robin, Plover** go on, with the changes below.
- One measurer at a time on a machine. Numbers taken while something else runs don't count.

### The joint
Every message: 128 bytes, `kind, version, run, …`; unused fields are 0. `loan`, `picture`, `voice` are u64 and only grow.

| App to helper | |
|---|---|
| `OPEN` | size of file 0 or -1; growing or not; kind (file, HLS); limits; known start time and seams |
| `GOAL` | run, voice, time, mode (exact; snap + slack; glance), sound track, byte hint or -1, **show** (0 = get ready, don't show). The newest replaces the older |
| `SHOW` | run: what was prepared may be shown |
| `TRACK` | run, voice, sound track, time. Dropped if run isn't the newest |
| `HAVE` | loan, cursor, file, block, slot, **bytes valid so far**, whether the file ends there. One `BACK` for each |
| `NONE` | cursor, file, block: behind the end, or the file changed. **Never for a network fault**; then `NEED` stays unanswered |
| `GROWN` | file, new size |
| `FREE` | picture number, once for each `PICTURE`, also of old runs |
| `HEARD` | place in the sound ring, counted from the helper's start |

| Helper to app | |
|---|---|
| `KIND` | one per track, at most 64: codec, language, size, pixel shape, turn, colour, length, start time |
| `READY` | opened; how many `KIND`; can it be jumped in |
| `NEED` | cursor, run, file, byte: **from here on, until I say otherwise.** Replaces that cursor's older one |
| `BACK` | loan |
| `PICTURE` | run, picture number, slot, time, how long, offsets, strides, size, crop, pixel shape, turn, layout, bits, colour, field, damaged; key, following or **final** (one per run; may also be key) |
| `SOUND` | run, voice, time, place (from the start), length |
| `SEAM` | byte, time before, time after |
| `END` | run, cursor |
| `TROUBLE` | scope (this run, the whole film), run, a code from a fixed list |

Rules:
1. The app **never waits to send**. `GOAL` is kept as one newest record until it fits. Nothing could be sent for 2 s: kill the helper. In the helper one thread only reads the socket and never waits for anything else.
2. The app takes at most 64 messages a round. More than 10,000 a second is a death.
3. Each field is limited **alone, before any arithmetic** (Blood ends the program on overflow). One bad message, or one of the wrong length: kill the helper, count a death.
4. Every loan and every picture goes back exactly once. A `HAVE` nobody waits for is answered with `BACK` at once. A picture slot is free when the app **and** the decoder have let go.
5. Every `GOAL` that isn't replaced ends with exactly one of: final `PICTURE`, `END`, `TROUBLE`. A goal behind the end gives the last picture, then `END`.
6. The helper finds the exact picture from the packets: the largest time at or before the goal, 1 ms tolerance. With snap, the final picture's time becomes the film's time, and the sound starts there.
7. A glance in work is finished unless it takes over 300 ms or an exact goal comes. (If each new press stops it, a held key can show one picture in 3 s.)
8. HLS: the app writes the playlist itself with numbers for addresses, because each line of ours holds the token.
9. A new helper gets new picture and sound memory, and the film's memory stays. Clock and sound stop at the last picture shown.
10. The app makes all memfds. Film: map it, then seal SHRINK, GROW, FUTURE_WRITE, SEAL (a size seal alone leaves it writable, proven). All ends are close-on-exec. Empty environment, all other descriptors closed.
11. The sandbox names what it refuses: `kill` and `tgkill` except itself, `ptrace`, `process_vm_*`, `pidfd_*`, `socket`, `connect`, `execve`, new processes, memory both writable and executable.

### Speed, in order of gain
1. **Decode on press.** Today the slider jumps on release. A second lane starts when the button goes down, and the lanes swap on release: 60 to 100 ms hidden from people on every slider jump. After the first jump works. **Cold and held are always reported side by side**, never only the good one.
2. **On the way to the goal, leave out pictures nobody refers to** (`skip_frame=NONREF`): about 40% less on real films. mpv's own rule would drop our exact picture, so find that one from the packets first. Off for HEVC with temporal layers. **Never** leave out the loop filter: later pictures are built on it.
3. Fetch from the exact byte, use bytes as they come, on press or when the pointer rests, over two connections in turn. One request per 256 KB block would cost up to 480 ms on a 30 ms line.
4. A jump waits **up to 50 ms** for its picture before the controls are drawn, not 12 (Robin). If the exact picture is under 30 ms away, the keyframe isn't sent.
5. First and exact pictures straight from our own buffer, with FFmpeg 8's synchronous flag, instead of FFmpeg's output queue: try it on day 1, with hashes.
6. The film is opened when its page has stood for 300 ms. Then Play is nearly free.
7. The helper runs at a slightly lower priority than the window (`setpriority`).

### Changes for A, F and G
- **Linnet:** today's film has no B-pictures, no loop filter and lasts 4 minutes, so it hides what real films cost. Measure with both: today's film, and 1080p High, 3 B-pictures, 8 Mbit/s, keyframes up to 10 s apart, joined to 2 hours; also as TS with open GOPs. **Compare a hash of the exact picture** with what ffmpeg gives; a drawn number can't show a spoilt picture.
- **Codex-PB15:** a store of 4 blocks, 0 to 100 ms per read, `SIGSTOP`, a socket buffer of 4 messages, noise in each freed slot, messages in an order chosen by the seed. False messages are good ones with **one** field at 0, 1, its limit, limit + 1, or the largest or smallest number.
- **Plover:** one request instead of two: `GET /Peebee/Videos/ID/stream?at=µs` answers 206 from that keyframe's byte, with `Content-Range` and the keyframe's time in a header. Jellyfin's own address stays as it is. Real television has open GOPs without IDR pictures, and MPEG-2: accept recovery points, or it falls back to the slow way.

### Left out of the first piece
Echo (the first picture is fast enough without it), ALSA, bwdif, HDR, the Wayland surface, VA-API. **Sound, tracks, speed and bwdif are in before the old player goes.**
