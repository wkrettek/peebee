# Stability, sound and sync for Peebee's own player
Marks: **[M]** measured or read here today, **[S]** from a source on the web, **[A]** assumed or from memory, to be proved first. Test programs: `/tmp/player/stable/{helper.c,host.c,kill.c,dmg.py}`. BENCH_OK was absent, so only short runs. The machine was busy (load 2 to 4), and it has no sound server and no FFmpeg headers: nothing below about real sound latency is measured.

## 0. Decisions
1. **One helper process per film**, `peebee-film`: a small C program holding all of FFmpeg, no network, no files. It demuxes and    decodes. The app keeps the clock, the sound output, the bytes of the film, and the screen. Cost of a jump: **under 0.1 ms**.
2. **Sound: libpulse, loaded when needed, in a thread of the app.** It reaches PipeWire and PulseAudio alike. Then ALSA `default`,    then no sound with the film going on. One stream per film, never made anew for a jump. Always 48 kHz float.
3. **The film clock is ours.** The picture starts it. The sound joins it, then steers it. No jump ever waits for sound.
4. **FFmpeg is linked statically into the helper, from our own pinned build with a short list of decoders.** Not the system's.    The brief's list of versions is out of date: Arch has 9.1 with soname **63** [S], so it would be four majors, not three.
5. **libav structs are touched only in C.** Blood sees one message format of ours.

## 1. Process model
### What it costs [M]
| | middle | 1 in 20 | max |
|---|---|---|---|
| Message there and back (SEQPACKET socket) | 0.003 ms | 0.024 | 0.176 |
| Helper fills a 1080p 4:2:0 picture in shared memory and signals | 0.107 | 0.151 | 1.6 |
| Copy that picture out of shared memory, if we had to | 0.223 | 0.262 | 0.9 |
| Helper start with Ubuntu's libav (135 lines of `ldd`), sandbox on | 21.1 | 28.0 | 30.5 |
| Helper start without libav, sandbox on | 0.87 | 1.07 | 2.0 |
| Crash until the next helper is ready (Ubuntu's libav) | 22.6 | 32.7 | 37.3 |
| Hung helper killed and reaped (one run) | 1.2 | | |

**A jump is 2 messages (go, first picture): about 0.01 ms, 0.05 for 1 in 20.** Each block of the film that isn't in shared memory yet adds one more message. The helper decodes straight into shared memory (`get_buffer2`), so there is no extra copy. If that fails for a codec, a copy costs 0.22 ms at 1080p; by size about 2 ms for 4K 10-bit [A]. Against the 33 ms target this is noise. A laptop's sleeping core may add 0.05 to 0.2 ms per wake-up [A]. The start is never part of a jump or of Play: a helper is started when a film's page opens. A static helper should start in 2 to 4 ms [A].

### The three choices
| | In the app | In the app, with guards | Helper process |
|---|---|---|---|
| Memory fault in a decoder | app gone | app gone, or worse: after a jump out of a signal handler, locks and heap are broken | picture stands still a moment |
| A call that never returns | thread can't be killed safely. `interrupt_callback` only covers reading, not decoding | same | SIGKILL, 1.2 ms |
| Memory | a limit hits the app | same | a limit of its own; the kernel picks it first |
| Break-in through a film | has the sign-in token, home folder, network | same | has the film it was given, and pixels |
| Leaks over 72 h | add up | add up | end with each film |
| Cost | 0 | 0 | 0.01 ms a jump, about 5 MB private memory [M, no film open], some 300 lines [A] |

mpv is in-process and only has read interruption (`stream_lavf.c:148`, `demux_lavf.c:978`). For it that is right: it is one window per film. "10,000 damaged films and the app never ends" can't be *promised* in-process, because FFmpeg keeps having memory bugs: [CVE-2026-8461](https://security-tracker.debian.org/tracker/CVE-2026-8461) is a write outside a buffer in the MagicYUV decoder that may run code, fixed in 8.1.2 [S]. Debian lists [78 open issues for its stable FFmpeg](https://tracker.debian.org/pkg/ffplay) [S].

I broke 150 films in four ways (5 kinds, 1.5 s decoded each, Ubuntu's 6.1.1): 0 crashes, 15 clean errors, slowest 0.24 s, at most
74 MB [M]. So crashes are rare, and tests with real files alone will not find them. The nightly run must be large and kill on purpose.

### Who does what
```
app (Blood)                                              peebee-film (C, sandboxed)
 bytes: http, sign-in, retries, cache  ── shared, app writes ──▶ AVIO reads blocks, demux
 film clock, what is due, jumps        ── socket: orders ──────▶ decode picture / sound
 sound thread (libpulse/ALSA) ◀── ring 48 kHz f32, 1 s ───────── swresample
 wgpu: YUV planes to the chip ◀── pool of pictures ───────────── get_buffer2
```
- **The app fetches the bytes.** That removes `relay.blood`'s port on localhost, keeps the token at home, survives a dead helper without fetching again, and tells us *why* nothing comes: if the helper waits for a block, it is the network, not the decoder. No player that lets lavf do the network knows that for sure.
- Shared memory: one `memfd` for pictures and sound, one for film bytes (the helper maps that one read-only). Both sealed against resizing, else a truncated file kills the reader with SIGBUS. The app maps pictures read-only; `std.os.mmap_ro_fd` exists [M].
- **The app trusts nothing.** It copies each message out of the socket, then checks: size at most 8192x4320, offset + stride x height inside the pool, format on our list, time finite, generation current. Pixels may change under us; that only looks wrong. This check is the one place for a unit test ("damaged files" in AGENTS.md), since **a Blood trap ends the app with 101** just like a crash would.
- Passing descriptors needs a little C on the app's side too (`spawn_io` only gives stdin/out/err [M]).

### The sandbox, tried here [M]
Works without root, on kernel 6.18: `NO_NEW_PRIVS`; Landlock with no file allowed (ABI 7, accepted); seccomp (`socket` and `open` tried and refused. It refuses `open` first, so Landlock's own refusal is not yet shown); an 8 GB `malloc` refused under a 4 GB limit.
- For real: a seccomp *allow* list. Unknown calls get ENOSYS, so a newer glibc falls back instead of dying.
- **Not bubblewrap or user namespaces:** Ubuntu 24.04 [refuses them to programs without a profile](https://bugs.launchpad.net/bugs/2046477) [S].
- A kernel without Landlock: go on with seccomp alone.
- Hardware decoding (#136) loads the driver first, opens the render node, then shuts the door. `ioctl` on that node stays open: a weaker sandbox, but a driver crash also stays in the helper. If the driver opens files later, that profile needs its folders [A].
- `prctl(PR_SET_DUMPABLE, 0)`: where dumps go to systemd-coredump, `RLIMIT_CORE=0` doesn't stop them [A], the death is noticed later, and pieces of films land on the disk.

### Memory ceilings
`RLIMIT_DATA` 1.5 GB (not `RLIMIT_AS`: drivers and shared memory use address space freely) [A: check with Mesa]. `av_max_alloc` 256 MB.
`max_pixels` 8192x4320. Pool of pictures: 10 at 4K, 16 at 1080p, plus what the codec holds, capped at 768 MB. Sound ring 1 s. Film bytes
in the app: 256 MB, back buffer included. `oom_score_adj` 800 on the helper, so the system ends it before the app.

### Watchdog
Each helper thread writes "started operation N" into shared memory; the app looks when it wakes anyway, and sets one timer only while something is running (no polling). The clock is `CLOCK_MONOTONIC`, which stands still while a laptop sleeps.
| Operation | Limit | Then |
|---|---|---|
| Open and read the head, not counting waits for bytes | 5 s | kill; ask the server to convert |
| One packet through a decoder | 2 s | kill, go on after that keyframe |
| Jump, bytes present, until a picture | 1.5 s | show the keyframe; at 3 s kill |
| Hardware decoder start | 2 s | kill; this film in software |
| Any sound call | 2 s | leave that sound thread behind, try the next output |
| Goodbye at the end of a film | 100 ms | kill |

If the helper's own CPU clock (`clock_getcpuclockid`) hasn't moved, the machine is starved: double the limit once.

### After a death, what the viewer sees
Pictures ahead and 1 s of sound are in shared memory and stay valid. The app goes on from them while the next helper starts (22 ms), opens and jumps to the last shown place (goal under 150 ms). Often nothing is seen; at worst a still picture with sound going on.
1. First death: same place again. 2. Again within 2 s of film: start at the next keyframe after it. 3. Third at one place, or fifth in a film: the path that exists, `Media.Failed`, where the app asks the server once to convert. 4. Then "Can't play this" (APP-28). Remember codec + "died" for the session, so that hardware decoding is not tried again for it. The log names signal, operation and place.

## 2. Sound
### Which output
| | For | Against |
|---|---|---|
| **libpulse** | reaches [pipewire-pulse, a drop-in for the PulseAudio daemon](https://man.archlinux.org/man/pipewire-pulse.1.txt) [S], and real PulseAudio; soname `.so.0` since ever; what ffmpeg uses for us now; one path to test | one more hop. Latency known by asking |
| PipeWire native | lowest latency, exact times | second path to test; realtime callback in our process; mpv must check for sinks and wait up to 50 ms for a link (`ao_pipewire.c`, `session_has_sinks`, `wait_for_init_done`) |
| ALSA | always there | one device, no moving, may block others |

Low latency is worth little to a film, *known* latency is worth a lot. So libpulse first. mpv prefers PipeWire (`ao.c`). Our order can change later behind one small interface: `open, write, flush, hold, delay`. `dlopen` both libraries, so that neither is needed to start.

### Rules learned from mpv
- `ao_pulse.c`: cork before flush ("works badly if not corked", in `reset`), 100 ms buffer, `prebuf` 0, ask the server for timing afresh each time, because the interpolated value can be bogus (`get_delay_hackfixed`). On our side: ask 10 times a second, 50 in the first second.
- `waitop_no_unlock` and the wait for READY have **no time limit**: a stuck sound server freezes mpv. Ours lives in its own thread with a 2 s limit.
- mpv sets volume per buffer without a ramp (`ao.c:613`). We ramp over 10 ms: no click.
- mpv starts neither picture nor sound until **both** are ready (`playloop.c:1163`). This is the wait we leave out.

### One stream, always fed
48 kHz, stereo, float32, for the whole film. swresample in the helper turns every rate and layout into that, also when they change in the middle (television). So the device is **never** reopened because of the film. Later 5.1/7.1: choose the layout from the sink's channel map once per film. Today is `-ac 2` as well (`player.blood:147`), so nothing is lost.
- While playing the thread always writes: film sound if there is some, else silence. Late start, early end, holes and a dead helper are then all the same case, and the clock source never changes.
- Damaged sound: NaN and infinity become 0, the rest is held to -1..1. Loud noise from a broken file is a harm to ears, not a glitch.
- **Every edge is faded**: 5 ms in after a jump, 5 ms out before a hold or flush, 5 ms around holes.

### Moments
| | How |
|---|---|
| Play, jump | The picture shows and starts the clock. The sound thread: hold, flush, take the ring of the new generation, *drop samples up to* clock + device delay, write, go. Expected 20 to 60 ms after the picture on a warm device [A] |
| Sleeping device, Bluetooth | May need 0.1 to 2 s to wake [A]. The film runs, the sound joins at the right place |
| Bluetooth delay | Part of the delay the server reports; samples are written that much earlier. After a jump the first 150 to 300 ms are silent [A]. If the reported delay is wrong nobody can know: a setting later, not now |
| Pause | Fade, cork, clock stops at the sample that was heard. Going on: uncork, the ring is still right |
| Hold an arrow key | Flush once, stay silent until 150 ms after the last press. No scraps of sound |
| Speed | New speed for samples not yet written, no flush, heard within 100 ms. Each written piece carries (film time, speed), so the clock stays exact |
| Volume | The same, with a ramp, within 100 ms. In our samples, not in the server: servers remember a program's volume and restore it |
| Device removed | The server moves the stream; only the delay changes. If the stream dies: connect again after 0, 0.5, 1, 2, 5 s then every 10 s, the film goes on by the system clock |
| Device plugged in | The server's choice. We do nothing |

**Speed without changed pitch:** do it in the app, after the ring, so a change needs nothing from the helper. mpv's `scaletempo2` is Chromium's algorithm with a BSD licence (`af_scaletempo2_internals.h`), 1,100 lines with its wrapper; the core we need is some 300. At 1.0 it is bypassed bit for bit. Range 0.5 to 2 (APP-1229). `atempo` needs libavfilter and a restart per change: the present one restarts ffmpeg (`player.blood:283`).

## 3. Sync
**The master is the film clock:** a line (film time, system time, speed), read by everybody. No audio callback, no frame count.
- **Without sound** (no track, no device, not yet joined) it follows `CLOCK_MONOTONIC`.
- **With sound**, every measurement gives `error = heard - clock`, where heard = film time of the last sample written - delay x speed. The middle of the last 5 counts.
  - under 5 ms: nothing. A sound card's drift of 100 millionths is 0.36 s an hour, so *something* must follow it.   - 5 to 80 ms: bend the clock by at most 1% until it fits. Not seen. (Today: 5% of the error at each step beyond 30 ms, so it depends on how often the loop runs, `player.blood:426`.)   - over 80 ms for 3 measurements: **the sound moves, not the picture**: skip samples or add silence, with fades.   - over 80 ms once: ignored. Bluetooth and PulseAudio give wild single values.
- Goal: |error| under 20 ms after 1 s and always under 45 ms, for 3 hours.
- Pictures are due by their own time, not by `count / rate` as now (`player.blood:250`), which is wrong for films of uneven rate.
- Late picture: skip it if the next is due too, but show one at least every 100 ms.

**Times in the film** are made clean in the helper; the app only sees times that grow within a generation.
| | |
|---|---|
| Picture without time | `best_effort_timestamp`, else the last + duration, else + 1/rate |
| Time goes back, or on by more than 5 s, in TS and AVI | a new offset for *both* tracks (mpv: 5 s if resets are possible, else 10,000 s, `video.c:421`). A track that jumps by about the same within 1 s gets the same offset, not one of its own |
| Same in MP4, MKV | a real hole: the clock runs through it, the last picture stays |
| Sound starts later or earlier | silence, or cut to the clock |
| Sound ends early | silence to the end of the picture |
| Picture ends early | last picture stays, to the end of the sound |
| Wrong rate in the head | measured from the times, not believed |

**No wrong picture after a jump:** each order has a generation number, 64 bits, never used twice. It is in every message, picture slot and sound piece. The app shows a picture only if the generation is the newest *and* its time is the last one at or before the target. A slot is not reused until the app gives it back and the chip has read it. After a new helper the numbers go on, so an old one's leftovers never match.

## 4. FFmpeg
**Versions.** Arch: [9.1, libavcodec 63, libavutil 61, 50 MB installed](https://archlinux.org/packages/extra/x86_64/ffmpeg/). Debian testing: 9.1. [Fedora: 44 has 8.1.4, 45 has 9.0.3](https://packages.fedoraproject.org/pkgs/ffmpeg/libavcodec-free/fedora-43-updates.html), and calls its build "limited in the number of codecs". Debian 13: 7.1. Ubuntu 24.04: 6.1. All [S]. 9.0 came out four months after 8.1 [S], so expect a new major at least yearly.

**What differs.** Fields are only stable within a major. Named in [APIchanges](https://code.ffmpeg.org/Traneptora/FFmpeg/src/branch/fjo-patch-1/doc/APIchanges) [S]: `AVFrame.channels`/`channel_layout` gave way to `ch_layout`; `key_frame`, `interlaced_frame`, `top_field_first` to `flags`; `coded_picture_number` deprecated; side data moved from the stream to
`AVCodecParameters`. When the old ones are removed, everything behind them moves. Wrong offsets don't fail; they read nonsense.

| Way | Verdict |
|---|---|
| System libraries, C part compiled per major, `dlopen` | 4 builds x 4 systems now, another each year, unknown until someone installs it. 21 ms start. Fedora's lacks codecs. Bugs differ by system. **No** |
| Accessor functions and AVOptions only | `AVFrame` planes, `AVPacket` and `get_buffer2` have none. **Not possible** |
| Shared libraries of ours beside the app | works; slower start, no gain over static |
| **Static in the helper** | one version, tested once, same everywhere, fast start. We owe the security updates. **Yes** |

**Build:** newest stable branch, pinned by checksum. `--disable-everything --disable-network --disable-programs --enable-pic`, then demuxers mov, matroska, mpegts, mpegps, avi, asf, flv, ogg, and single-track ones; decoders h264, hevc, vp8/9, av1 (hardware) + libdav1d, mpeg1/2/4, msmpeg4, vc1/wmv, mjpeg, theora, aac, ac3/eac3, dca, truehd, mp1-3, opus, vorbis, flac, alac, pcm, wma; pgs, dvdsub, dvbsub; the matching parsers; swresample; `bwdif` if no shader does it. Anything else: the server converts, as now. That leaves out rare decoders such as MagicYUV, where the bugs above live. This is a change: `CAN` in
`main.blood` says "everything" today, and must then list what the helper has. Have the helper print the list, so it can't disagree.
- **Size:** Ubuntu's five libraries are 20.7 MB [M], with all encoders. Ours: 6 to 10 MB, 3 to 4 packed [A]. *Build it first and write down the number.*
- **Licence:** this configuration is LGPL 2.1 or later, dav1d BSD: fine in a GPLv3 app. Ship the texts and offer the exact source beside each release. Never `nonfree`.
- **Patents:** we would hand out H.264, HEVC and AAC decoders ourselves, which Fedora avoids. Others do it, but it is the owner's decision.
- **libva** can't be linked in: old libva with a newer driver fails [A]. The helper `dlopen`s the system's `libva.so.2`; without it, software.
- **Updates:** a nightly job compares our pin with FFmpeg's releases and opens an issue; the aim is a new app within 7 days if a decoder we ship is hit. Today updating is unpacking an archive by hand (`docs/desktop-app.md`), so old copies stay. The sandbox is what makes that bearable.
- `tools/archive-app.sh` gets `lib/peebee/peebee-film`; `tools/try-app.sh` drops `ffmpeg` from its four lists and must *play a film*, not only open a window.

**Blood or C?** C, for everything with an `AV...` in it. Blood's FFI is good (`@repr(C)`, `extern service`, `@c_fn`), but it never reads a C header [M, `blood guide ffi`]: each of those structs would be copied by hand, and a wrong offset compiles. libav also needs callbacks on its own threads, macros and inline functions. Every access would need
`std.Unsafe`, so Blood would protect nothing. C in a sandbox is safer than unsafe Blood in the app. For our own messages: one header, fixed sizes, `_Static_assert` in C, read as
bytes in Blood. Keep the policy (clock, what to do after a death, what to jump to) in Blood, where it can be tested without a film. libpulse/ALSA: a C file of some 250 lines in the app with a flat interface, because of callbacks and the 2 s limits.

## 5. Lifecycle
- **App dies in any way:** the helper's main thread only waits on the socket; end of socket is `_exit`, even while others decode. Second net: `PR_SET_PDEATHSIG`. Tried [M]: app killed, busy helper gone after 0.16 ms. **Trap:** that signal also comes when the *thread* that started the helper ends [M]. So start it from the window's thread, not from a pool task. `setpriv` goes away.
- **Close:** place first told to the server (as now, 1.5 s at most), helper killed without waiting, sound faded 5 ms. A helper stuck in the kernel (driver) can't be reaped: a reaper thread waits for it, nobody else.
- **Sleep and wake:** both clocks we use stand still, so the film doesn't jump. On wake (`CLOCK_BOOTTIME` ran ahead of `CLOCK_MONOTONIC` by over 1 s): drop connections, flush the sound, join again, new helper if hardware decoding was on.
- **Server restart, network gone:** the app repeats from the exact byte after 0, 0.25, 0.5, 1, 2 then every 5 s. The film plays on from what is loaded; after 0.5 s without a picture "Waiting" shows (as now). Give up after 60 s of no answer, matching HARD-1208/1209, and keep the place. 401 goes to sign-in (APP-7), 404 to "Can't play this". A different length or `ETag` than before means another file: open anew at that time.
- **Film cut short:** not "ended", not watched (APP-2020).
- **72 hours:** a new helper per film ends all libav leaks. In the app everything is a fixed pool, allocated at Play. Test on private memory, open files, threads and chip textures: flat after hour 1, within 2%.

## 6. What can go wrong, worst first
L = likelihood, D = damage, 1 to 5. "Short" tests run with every change (5 s each at most), "night" in `e2e/wide.test.mjs` or `e2e/fuzz/nightly`.

| # | Failure | LxD | Answer | Test that proves it |
|---|---|---|---|---|
| 1 | Wrong or old picture after a jump | 4x4 | generation, exact time | night: 10,000 random jumps, every picture carries its number as black and white blocks; read back from the screen. Short: 40 |
| 2 | Sound and picture apart | 4x4 | film clock, sound steers | flash and beep each second, recorded from a null sink: under 20 ms after jump, pause, speed. Night: 3 h |
| 3 | Network stops or server restarts | 4x4 | bytes in the app, repeat | short: server killed for 3 s while playing, no "failed". `line native` has the rest |
| 4 | Old FFmpeg with a known hole on people's machines | 4x4 | sandbox, short list, nightly check | helper asked to open a file, a socket, a program: all refused, on all 4 systems |
| 5 | Decoder crashes | 3x5 | helper, start again | short: SIGSEGV to the helper 3 times during a film: same window, clock never off by 0.5 s. Night: 10,000 damaged films |
| 6 | Jump waits for the sound | 4x3 | picture starts the clock | jump with a sound device that takes 2 s to open: picture within the usual target |
| 7 | Device gone, sound server restarted | 4x3 | feed on, connect again | null sink removed and server restarted in the middle: time goes on, sound is back within 3 s |
| 8 | Hang in a decoder | 2x5 | watchdog | test build of the helper that spins on order: picture again within 3 s, buttons answer all the time |
| 9 | Missing codec, film refused | 3x3 | helper's own list, server converts | one film of each kind in `try-app.sh` |
| 10 | Times jump or are missing | 3x3 | cleaned in the helper | joined TS recording, AVI with B-frames, MP4 with a hole: time grows, A/V under 45 ms |
| 11 | Sleep and wake | 4x2 | clocks, join again | clock check in the core; by hand on a laptop before each release |
| 12 | Clicks | 4x2 | fades, one stream | recorded sine: no step between samples above 0.1 at 50 jumps, pauses, volume, speed |
| 13 | Memory eaten by a hostile film | 2x4 | limits, helper ends first | film that claims 16384x16384 and 10,000 tracks: refused, app under 400 MB |
| 14 | Slow leak | 2x4 | process per film, pools | 72 h before a release; night: 500 films opened and closed, 1 h of jumps |
| 15 | Helper left over | 2x3 | socket end, death signal | `kill -9` of the app in every state (opening, jumping, paused): none after 0.5 s |
| 16 | Break-in through a film | 1x5 | sandbox, no token in the helper | the same as 4, and the app is given nonsense by a false helper: 1 million random messages, no trap |
| 17 | Graphics driver hangs | 2x3 | in the helper, then software | helper told to block at start: software picture within 3 s |
| 18 | No sound device at all | 2x2 | system clock | this machine: the film runs at the right speed, "no sound" isn't an error |
| 19 | Film changed on the server | 1x3 | length and `ETag` | file replaced while playing |

**How to test sound here:** nothing listens today; client tests check volume only on the web (`client.test.mjs:596`). Add `pipewire`, `wireplumber`, `pipewire-pulse` to `tools/setup.sh clients`, a null sink per test, and record its monitor. That proves 2, 6, 7 and 12 on the real path.

**10,000 films in a night:** our own harness drives the real helper with the app's core, no window, 2 at a time: at 0.3 s each [A] 25 minutes. Half through a helper built with AddressSanitizer. Then 200 through the real window. Each finding is kept in `e2e/fuzz/known.mjs` style with its seed. "The app never ends" rests on the 1 million false messages as much as on the films.

**10,000 jumps** at 70 ms: 12 minutes.

## 7. Order of work, risks, open questions
1. Static FFmpeg build: size, start, four systems. (Decides section 4; do it before anything depends on it.)
2. Helper with sandbox, shared memory, messages; false-helper test. 3. Core with film clock, no sound: jumps against the targets.
4. Sound thread with the recorded tests. 5. Watchdog and deaths. 6. Night runs. 7. Hardware decoding.

**Biggest risks:** (a) FFmpeg's security updates become our duty, and the app can't update itself. (b) Real sound latency is unknown until tested on real devices, Bluetooth most of all; the design hides it but doesn't remove it. (c) Hardware decoding inside a sandbox: passing pictures as dmabuf to wgpu and what each driver opens later is unproven, and `ui` takes only RGBA images today.

**For the owner:** may we hand out H.264, HEVC and AAC decoders ourselves? If not, the fallback is the system's FFmpeg with a helper per major (60 to 63); the process model stays the same.

**In mpv's favour:** its sync and output code has years of odd devices in it. Read its comments before changing a rule above, and keep a copy of its behaviour for the same recorded tests as a yardstick.
