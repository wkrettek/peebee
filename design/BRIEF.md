# Peebee's own Linux video player: brief for design reviewers

Peebee is a Jellyfin-compatible media server plus a web client and a native Linux client, all in Blood (language 0.0.22, by Anomaly; tools: `. ~/.peebee/env`, then `blood guide`, `blood guide std`, `blood map --sig PATH`, `blood show NAME`). GPLv3. Read-only checkout for you: /home/claude/bloodfin (main). Rules: AGENTS.md. Structure: ARCHITECTURE.md. Behaviours: SPEC.md (sections "Playing", "Habits", PERF rows).

**The owner's decision:** build our own player, not libmpv. "Use wisdom from libmpv but just make it better and more integrated. Player/harness codesign. Solid E2E tests. Perf and stability are critical." Also standing rules: match Jellyfin's behaviour, keep it simple, clever inside where numbers prove it, few unit tests, end-to-end tests for everything people notice.

**Today:** clients/native/player.blood (398 lines). Each jump kills two ffmpeg programs (picture, sound) and starts two. Pictures come as RGBA through a pipe. clients/native/main.blood is the window loop, clients/app/* is shared UI/logic for web and native, clients/pkg is Blood's own `ui` library (wgpu-native underneath). The server is server/*.blood; it knows each file's keyframe index (server/keys.blood: MP4, Matroska, and a search for MPEG-TS), serves files by HTTP range and HLS pieces.

**Measured (1080p, 2 cores, no graphics chip, middle / 1 in 20, ms):**
| | our app now, on screen | mpv 0.37 on screen | FFmpeg libs, picture in memory | libmpv, picture in memory |
|---|---|---|---|---|
| 3 s back | 350/499 | 180/231 | - | 103/148 |
| file as it is | 407/512 | 99/182 | 66/152 | 81/158 |
| repacked (HLS) | 406/532 | 165/215 | 67/163 | 74/143 |
| encoded by server | 322/357 | 99/200 | 56/120 | 67/139 |
| recording, no index | 674/2119 | 83/166, 3 of 20 never came | 189/224 | 190/201 |
First keyframe (not the exact picture) with FFmpeg's libraries: 8 to 10 ms, 81 in a recording. Putting a picture on the screen in our app costs about 65 ms here (software rendering), seeing it about 30.
**Goals:** loaded already 50 ms, file/repacked 100, recording 150; feels instant; 4K60 on an ordinary Intel laptop with hardware decoding later (#136); never crashes the app on a damaged film.

**Allowed building blocks:** FFmpeg's libraries (libavformat, libavcodec, libavutil, libswscale, libswresample) as demuxers and decoders, called from Blood or from a small C shim if that is safer; system audio (PipeWire/Pulse/ALSA), VA-API, Wayland/X11, wgpu. "Our own player" means our own core: timing, seeking, caching, sync, output. Not reimplementing codecs.
The app must run on Debian 13, Ubuntu 24.04, Fedora 43, Arch (tools/try-app.sh), which ship different FFmpeg versions (6.1, 7.1, 8.x).

**mpv source to learn from:** /tmp/mpvsrc/mpv (GPLv2+/LGPL, so ideas and even adapted code are licence compatible with GPLv3 with attribution; prefer ideas). Useful: demux/demux.c (packet cache, seek ranges, back buffer), player/playloop.c, player/video.c, player/audio.c, player/loadfile.c, video/decode/vd_lavc.c, audio/out/buffer.c, DOCS/.

**For you:** you review and design, you change nothing in the repository, push nothing, post nothing on GitHub. Scratch only in /tmp/player/YOURNAME. The machine has 2 cores and a test suite is running: no long or heavy jobs unless the file /tmp/player/BENCH_OK exists. Be concrete: file names, line numbers, numbers. Say what you verified and what you assume. No praise, no padding.

**UPDATE from the owner: aggressive targets, better than mpv in every row** (on screen, 2 cores, no chip, middle / 1 in 20): loaded already 33/60 ms; file as it is and repacked: first picture 40, exact 70/120; recording without index: first 50, exact 90/160, all come; Play to first picture 150; holding an arrow key: a new picture every 50 ms and the last press wins; 4K60 on an Intel laptop with no dropped picture; 10,000 random jumps with no wrong picture; 10,000 damaged films and the app never ends; 72 hours without a leak.
