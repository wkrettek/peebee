# Picture path: from a decoded picture to light
Marks: **[M]** measured here today, **[R]** read in the source, **[C]** calculated, **[S]** from the web, **[A]** assumed, prove first.
Paths: `ui/` = `clients/pkg/ui/`, `mpv/` = `/tmp/mpvsrc/mpv/`. Test program: `/tmp/player/picture/bench/` (`bench.c`, `video.inc`, patched copy of `ui/linux`; build with `mk.sh`).
Machine: 2 cores, no chip (llvmpipe), Xvfb 1920x1080, **other tests running (load 1.3 to 4)**; 60 pictures per row, flat colours. Numbers are middle / 1 in 20.
Nothing here was tried on a real graphics chip, on Wayland, or with VA-API: this machine has no `/dev/dri` and no compositor.

## 0. Decisions
1. **Now:** planar YUV in, colour in a shader, a pass of its own under the UI. On a machine without a chip: convert on the CPU and *copy* into the window's buffer instead of drawing it. One small patch to `ui` carries both.
2. **Next, Wayland:** the film gets a surface of its own (subsurface + linux-dmabuf), fed from its own thread. VA-API pictures go to the compositor with no copy. The UI lies over it, transparent.
3. **Next, X11:** VA-API, copy back to memory, same shader path. Not zero copy, and good enough as the fallback.
4. Do not import dmabufs into wgpu: wgpu-native v29 has no way to do it (section 2).
5. The clock is the film clock; the display only tells us where its refreshes are. Presentation feedback, not guesses, says when a picture was shown.
6. The decoder can live in a helper process. It costs the picture side nothing.

## 1. Where the 65 ms and the 30 ms come from
### Measured with Blood's own C host, 1080p window [M]
"Seen" = from picture in memory until another X client reads the new colour from the screen.

| what is drawn | upload | present() | **seen** |
|---|---|---|---|
| **Today:** RGBA image, black behind it, one dark bar (as `clients/app/player.blood:728-770` draws) | 2.5/7 | 47/72 and 58/81 | **54/82 and 69/92** |
| Today, and the picture finds a UI frame being drawn before it | 3/6 | 102/153 | **105/156** |
| RGBA image alone | 2.3/7 | 20-31/35-57 | 26-41/47-66 |
| YUV, shader, bilinear | 0.5/0.7 | 26-33/41-54 | 31-38/45-58 |
| YUV, shader, nearest at 1:1 | 0.5/1 | 20-24/36-47 | 24-30/44-55 |
| Same pass, almost no work per pixel (the floor of drawing) | 0.5/0.7 | 9-13/20-25 | 13-18/26-31 |
| **Copy route:** CPU converts, `wgpuQueueWriteTexture` into the swapchain picture, no controls | 1.4/3 (incl. converting) | 2.9/6 | **8/14** |
| Copy route with one dark bar of 1920x180 on top | 1.5/3 | 8/14 (one run 20) | **14/21** (worst run 27) |
| Shared memory straight to X11, no wgpu (absolute floor) | 1.5/3 | 0 | **3/7** |

Read as:
- **The 65 ms are drawing.** Our real frame costs 54 to 69 ms in this test. That is llvmpipe painting 2 million pixels three times (black, film, bars) with sRGB blending, and `wgpuSurfacePresent` waits for it (`ui/linux/wgpu_linux.c:1518`; nearly all time is inside that call).
- It is **work, but avoidable work**: the black under the film is never seen; the film is decoded from sRGB, blended and encoded again though it is opaque.
- **FIFO is not the culprit on this machine:** fifo, mailbox and immediate gave the same numbers within noise [M]. On a real display it matters (section 5).
- **A hidden second cost:** a jump first redraws the controls, and only then can the picture be taken. `main.blood:209` cuts, `:222` finds no picture yet, `:236` paints the UI (about 50 ms), and only the next round shows the picture. With pictures arriving in 10 ms this *doubles* the time (105 ms row).
- Upload today makes a new texture, view, bind group and staging buffer for every picture (`wgpu_linux.c:968-989`, `:623-635`) and submits on its own (`:949`). 2.5 ms, up to 7. Planar with three reused textures: 0.5.
- The pipe: converting to RGBA costs about 2 ms a picture and the pipe about 1 more [M, 125 pictures, whole-program times]. Not the main cost here.
- **The 30 ms of "seeing" are the test's.** Reading the whole 1080p screen over X11 takes 3/8 ms [M]; one pixel is a single small round trip, far less (not timed alone). I did not read the test that gave 30; if it starts a program for each screenshot, that is it [A]. Tests should read a few pixels through one open connection, or the player's own feedback log. That is honest: mpv must be measured the same way.

### How low it can go
| | no chip, this machine | with a chip, 60 Hz |
|---|---|---|
| Decoded to handed over | copy route **3 ms**, with controls **8 to 10** | 0.5 (upload) + under 1 (draw) [A for the chip] |
| Handed over to visible | about 5 (X server) | next refresh: 0 to 16.7, **middle 8.3**; one refresh more where a compositor mixes |
| **Together** | **8/14, with controls 14/21 [M]** | **about 10** straight, **about 25** through a compositor [C]; at 120 Hz half of that |
| Floor | 3/7, own shared memory path | the wait for the refresh. Nobody can beat it at a jump |

For "loaded already 33/60" on this machine: 14/21 for the picture leaves about **19 ms** (middle) for the message, decoding and waking. With only YUV + shader and llvmpipe the budget is spent before decoding starts, so **the copy route is needed for the target**, not optional. "First picture 40" leaves 26. To get the last 6 ms: while a jump is running, let the controls keep their last drawing and change only the slider.

## 2. What Blood's `ui` can and can't do on Linux [R]
| Wish | State | Where |
|---|---|---|
| Upload | RGBA8 sRGB only, new texture each time | `wgpu_linux.c:954-989` |
| External slots | in the API, but the Linux functions are stubs that return 0. (Mac binds textures; Windows uploads) | `shell_linux.c:2254-2263`, `window/shell.blood:1046-1072` |
| Own shader | no; one fixed module | `wgpu_linux.c:487-541` |
| Hook into a frame | `ui_gpu_post_next`: gets device, encoder, target. **Headless only**, and drawn *after* the UI | `wgpu_linux.c:354-360`, `ui_linux.h` |
| YUV or 16-bit formats | device asks for limits but **no features**, so no NV12, no R16Unorm | `wgpu_linux.c:820-826` |
| Raw Vulkan handles | none. wgpu-native v29 exports only *Metal* getters (checked with `nm -D`); nothing imports a texture | `/usr/local/include/webgpu/wgpu.h:1286-1304` |
| Present mode | FIFO, fixed; frames in flight left at the default of 2 | `wgpu_linux.c:479`; `wgpu.h:1148-1160` |
| Wayland surface, X11 window | in `LinuxShell`, not given out | `shell_linux.h` |
| Transparent window | the code is there, used only for panels | `wgpu_linux.c:858`, `shell_linux.c:862` |
| Frame callbacks | used inside, not passed on. `present` **blocks the app's only UI thread** until the last frame was shown, up to 100 ms | `wayland_linux.c:1219-1237`, `shell_linux.h:67`, `shell_linux.c:1661` |
| Presentation time | not there at all (no wp_presentation, no Present events) | registry list `wayland_linux.c:894-930` |

`gpu_fence` is a stub too (`shell_linux.c:2263`). So nothing in the public API helps. But **the library is a copy that we fetch ourselves** (`tools/setup.sh`, `ui_library`), so a patch file applied there is cheap to carry: `clients/ui-video.patch`, and its hash goes into `pkg/.commit` or old copies stay unpatched. Offer it upstream. Blood's web files come from the same copy and are not touched.

wgpu upstream: a Firefox bug says multi-planar dmabuf import for wgpu's Vulkan (PR #10629) still [awaited review](https://bugzilla.mozilla.org/show_bug.cgi?id=2008705) in a page copy of 3 December 2026 [S]. Waiting for it, or building our own wgpu-native in Rust, is not a plan for now.

## 3. Lessons from mpv [R]
1. **Output has its own thread and a queue of one** (`video/out/vo.c`, `vo_queue_frame`). The player loop never waits for the display. We wait on the UI thread.
2. **A picture is aimed at a refresh, not at a time.** From feedback it keeps a grid of refreshes; a picture goes to the nearest one and is presented **half a refresh before it** (`vo.c`, `render_frame`). The rounding edge moves between 0.4 and 0.6 (`vo.c:1239-1241`) so jitter can't flip pictures between two refreshes.
3. **Lateness is judged by two of the last three pictures**, then it presents earlier, and only drops when that didn't help (`check_timed_frame_late`).
4. If the rate is close to the refresh rate, a queued late picture never catches up: drop one. At 24 on 60 it drains alone (`late_frame_catches_up`).
5. Feedback for a window drawn by Vulkan is possible from outside: Present events on X11 (`x11_common.c:1382,1629`), wp_presentation on Wayland (`wayland_common.c:2577`). The latter also says whether it was **direct scanout** (`:2586-2590`).
6. `vo_dmabuf_wayland`: VA-API surface -> `vaExportSurfaceHandle` (composed layers) -> `zwp_linux_buffer_params_v1` -> attach. Buffers are kept per surface id, 15 wanted (`vo_dmabuf_wayland.c:52,179-216,301-330`). A decoder surface may be reused **only after `wl_buffer.release`**. The compositor scales (viewporter) and turns (`wl_surface_set_buffer_transform`).
7. `hwdec_vaapi.c`: it *tries* each format by mapping a 128x128 surface first, instead of trusting lists. Do the same at start.
8. `display-resample` bends the film's speed to the display and resamples sound. **Leave it out:** it needs constant rates, and changes the pitch for a gain few see.

## 4. The path in stages
### Stage 1, now: software decode
```
decoder -> planes in shared memory (get_buffer2) -> video thread: upload to a ring of 3 -> UI thread: pass 1 film, pass 2 UI -> present
no chip:                                            video thread: convert+scale to BGRA -> UI thread: write into the swapchain picture, then UI
```
The patch, about 350 lines of C and 30 of Blood [A; my proof of the core is 44 dense lines, `video.inc`]:
```c
typedef struct { const uint8_t *plane[3]; uint32_t stride[3]; uint32_t w, h;   // checked by the app first
  uint8_t layout /*I420,NV12,I422,I444*/, bits /*8,10,12*/, matrix, range, transfer, primaries, chroma_at, turn;
  float crop[4]; uint64_t id; } UiVideoFrame;
uint64_t blood_linux_video_put(host, const UiVideoFrame *);        // any thread; copies, returns
uint64_t blood_linux_video_show(host, id, const float rect[4]);    // UI thread; 0 = no film
uint64_t blood_linux_video_shown(host, UiVideoShown *out, cap);    // id, time, refresh, how
```
- Pass 1 draws through a **non-sRGB view** of the swapchain picture: film values go out as they are, no pow per pixel, no blending. Pass 2 is the UI with `loadOp = Load`; skip it when there is nothing in it. Works on llvmpipe [M].
- `ui` must not paint black under the film: pass 1 clears. The app leaves that rectangle empty (`player.blood:763-770`).
- Use the copy route if the adapter says it is a CPU (`WGPUAdapterType_CPU`). It needs `CopyDst` on the surface; ask the capabilities and else draw.
- Other pixel shapes: anything unusual (4:1:1, palettes, big endian) goes through swscale to I420 or I444. One path, no second shader set.
- Frames in flight: **1** while paused or jumping, 2 while playing (`desiredMaximumFrameLatency`). On llvmpipe 1 was not faster [M]; the gain is on real displays [A].

### Stage 2, next: VA-API, no copy
| Option | For | Against |
|---|---|---|
| **A. Wayland subsurface with dmabuf (choose)** | no copy, no drawing by us; the compositor can scan it out; film doesn't wait for the UI; colour and HDR go to the compositor; mpv proves it | needs handles from `ui` and a transparent window; colour and scaling depend on the compositor; Wayland only |
| B. Own wgpu pass with imported dmabuf | one path, our shader | impossible with wgpu-native v29 |
| C. Own Vulkan device on that subsurface (by hand or libplacebo) | our colours, HDR, scaling everywhere on Wayland | 800+ lines [A], or a library whose version differs on each system |
| D. Copy back to memory, then stage 1 (**X11, and fallback**) | works everywhere, same shader | 2.2 GB/s at 4K60, section 4a |
| E. X11 child window | a true X11 zero-copy path (VPP to RGB, DRI3, Present) | a child covers its parent: the controls can't lie over it without cutting holes. No |

How A works:
- Patch gives out `wl_display`, `wl_surface`, compositor and globals; the window becomes transparent only while a film is open.
- The film surface is **desynchronised**, on its own event queue, committed by the video thread. A slow UI frame (JSON, layout, text) can no longer make a picture late. Switch to synchronised while the window changes size, or film and window tear apart.
- Order trick: with controls away and no subtitle, place the film **above** the window (it is opaque, so the compositor may scan it out alone); with controls, **below** it. Both are one request that takes effect with the parent's commit. [A, test on GNOME and KDE]
- Letterbox: a black one-pixel surface (viewporter scales it), under the film.
- Wait for release before giving a surface back. Pool: what the codec needs + 4. `vaSyncSurface` before export, as mpv does.
- If anything is refused (format, modifier, no dmabuf) -> D at once, same picture, remembered for this film.

### 4a. Bytes [C]
One picture: 1080p I420 3.11 MB, RGBA 8.29; 4K I420/NV12 12.4, P010 24.9, RGBA 33.2.
| Option | copies of a picture | 1080p24 | 1080p60 | 4K60, 8 bit | 4K60, 10 bit |
|---|---|---|---|---|---|
| Today (convert, pipe in, pipe out, staging, chip) | 5 x RGBA | 1.0 GB/s | 2.5 | 10 (today shrinks to 1080p) | - |
| Stage 1, YUV + shader (staging, chip) | 2 x YUV | **0.15** | **0.37** | 1.5 | 3.0 |
| Stage 1, copy route (convert, staging, buffer, X server) | 4 x RGBA of the window | 0.8 | 2.0 | as the window | same |
| Stage 2 A, dmabuf | **0** | 0 | 0 | **0** (display reads 0.75) | 0 (reads 1.5) |
| Stage 2 D, copy back | 3 x NV12/P010 | 0.22 | 0.56 | 2.2 | 4.5 |

Copying back must not read write-combined memory byte by byte: use `av_hwframe_transfer_data` into normal memory. D at 4K60 10 bit is the one row that may drop pictures on a weak laptop [A].

### The special cases
| Case | Stage 1 (shader or CPU) | Stage 2 A (subsurface) | Missing in `ui` |
|---|---|---|---|
| **Colour** | matrix and range from the stream; unknown: 601 below 720 lines, else 709 | `wp_color_representation` if offered, else trust the compositor | everything |
| **10 bit** | R16Unorm textures and a small dither to 8 bit. Needs the 16-bit feature at device start; else R16Uint and filter by hand, or swscale | P010 straight | feature request, format |
| **HDR to SDR** | shader: PQ/HLG to light, BT.2020 to 709, BT.2390 curve, fixed peak from the stream. No peak detection at first. Dolby Vision profile 5 without a base picture: ask the server | HDR screen: `wp_color_management`. SDR screen: VPP tone mapping if the driver offers it, else D and our shader. **Never pass HDR on unmarked**: it looks grey | shader |
| **Scaling** | bilinear up; going down by more than 2, take 4 samples. Lanczos later, only if somebody can see it | viewporter | - |
| **Pixel aspect, crop** | only numbers: rectangle and source | viewport source and destination | rectangle |
| **Turned films** | turn the texture coordinates; CPU route: turn while converting | buffer transform | - |
| **Interlacing** | bwdif, on the CPU. It lives in **libavfilter, which is not on the brief's list: allow it**, instead of writing our own. One picture out per picture in, as today | `deinterlace_vaapi` (also libavfilter), else D and bwdif | - |
| **Subtitles** | text as today, `ui` draws it. Picture subtitles: RGBA image over the film, uploaded only when they change | same, in the window above. Shown subtitles prevent scanout; fine | - |

Order: 10 bit and HDR to SDR belong in stage 1: HEVC 10 bit is common, and today swscale does it without tone mapping.
**On the copy route** HDR goes through a 3D table (33 steps), else it is too slow [A].

## 5. Frame pacing
**Clock:** film time comes from the film clock (sound steers it). Pictures carry their real timestamps. Drop the `fps=` filter and `f.taken / f.rate` (`Film.due`): with variable rates they are simply wrong, and doubled or lost pictures result.

**Choosing a refresh** (from mpv, simpler):
```
grid  = last known refresh + n * interval            (from feedback; without it, no grid)
phase = place of the picture between two refreshes   -> later one if phase > edge, edge drifts 0.4..0.6
hand over at: chosen refresh - half an interval      (Wayland with commit-timing: set the time, hand over early)
no grid, or a variable refresh display: hand over exactly when due
```
- **24 on 60:** 2 and 3 refreshes in turn, never 2-2-3-3. 23.976 on 60: one refresh too many every 17 s (mpv says the same); not worth bending sound for.
- **60 on 59.94, or 60 on 60 with drift:** one drop when a full refresh behind, not two pictures trading places.
- **Late:** more than one is due -> show the newest, count the others. Behind for 1 s -> tell the decoder to skip pictures nobody refers to. Never slower than 10 pictures a second (mpv's rule).
- **Hidden window:** no frame callbacks come. Take pictures by the clock and throw them away; sound goes on. Today each `present` may hang there up to 100 ms once.
- **After a jump** pacing is off: show at once, whatever comes first. Pacing starts with the second picture.
- **Holding an arrow, a picture every 50 ms:** pictures carry the jump's number. The video thread shows the newest one; a picture of an older jump is shown only if nothing newer was. Two UI frames in 50 ms are impossible here today (47 to 58 each), easy on the copy route.

**When was it really shown?**
| | how | gives |
|---|---|---|
| Wayland | `wp_presentation.feedback` on the commit | time, refresh, zero copy or not, "discarded" |
| X11 | `xcb_present_select_input` on our window, from our own event queue (works beside Vulkan's, mpv does it) | time and refresh number |
| neither | time after `present()` + half a refresh | estimate; mark it as such |

All of it goes into a ring of the last 512 pictures: number, film time, due, handed over, shown, how. The sound side reads the delay from it (lip sync), and the tests read it as a file, as `--a11y-file` works today.

**Fifo-v1 and commit-timing-v1** let the compositor hold a picture until its time. KWin's commit-timing was [announced for Plasma 6.8](https://phoronix.com/news/KDE-KWin-Wayland-Commit-Timing) [S]; for GNOME I could not confirm a version. Use when offered, never require.

**The UI loop** (`main.blood`), even before any of this:
1. On a jump, don't draw at once. Wait up to 12 ms for the picture and draw both together. This alone can save about 50 ms here.
2. Position news four times a second repaints the whole window (`TELL_NS`, `main.blood:223`). While the controls are hidden nothing visible changes: don't.
3. `scene.wants_frame_now()` wakes every 8 ms (`:244`): keep that away from the film's pictures, or in stage 2 it no longer matters.

## 6. Decoder in the app or in a helper, seen from the picture
| | in the app | helper |
|---|---|---|
| Software pictures | frame pool in memory | same pool in a memfd, decoder writes straight into it: **no extra copy** |
| Waking us | condition variable | one byte on a socket; the stability report measured 0.107 ms for picture + signal |
| VA-API | export once per surface | same fds over SCM_RIGHTS, **once per surface**, then only its number |
| Driver crash (real with VA-API) | app gone | last picture stays, helper comes back |
| Who gives buffers back | reference count | explicit "free" message, and everything is free when the helper dies |

**Helper.** The Wayland connection, and so `wl_buffer` and commits, must stay in the app: a subsurface belongs to its parent's connection.
Contract: a slot is never written before the app gave it back; a slot carries jump number, film time, size, strides, colour. The app checks `offset + stride * height` against the pool before the C code sees it. Pool: 3 shown or waiting + what the codec needs. For quick jumps backwards decoded pictures can stay in the pool: 100 pictures of 1080p are 311 MB, so keep only a few (keyframes at half size are 0.8 MB each) [C].

## 7. Tests that prove it
1. **Exact picture:** films with the picture number as a bar code of flat blocks; read ~20 pixels through one open X connection. 10,000 random jumps, compared with the ffmpeg program's answer.
2. **Seen time:** same reader, time from key press. Same reader for mpv. Fail when 1 in 20 passes the limit.
3. **Pacing:** the feedback log: 60 s of 24, 23.976, 25, 50, 60 and variable rate: allowed gaps, no dropped or doubled one.
4. **Colours:** bars in 601/709, limited/full, 8/10 bit, PQ, HLG; both routes (chip shader and CPU copy) within 2 steps of 255 of each other.
5. **Both windows:** Xvfb, and a headless Weston for the subsurface (order, resize, subtitles, close). dmabuf itself needs a real chip.
6. **4K60 can't be proven on this machine or in CI.** It needs one real Intel laptop with GNOME, and KDE. Until then #136 stays a claim.

## 8. Wins
| | from -> to | certainty |
|---|---|---|
| Copy route without a chip | 54-69 -> 14 ms seen, with controls | high [M], flat pictures, no scaling |
| Don't draw the controls before the picture of a jump | 105 -> 54 today, 14 with the above | high that it waits [M+R]; how often in the real app, medium |
| No black, no blending, no sRGB round trip | 54-69 -> 31-38 ms seen (no controls in the second number) | high here; on a chip under 1 ms |
| Planar instead of RGBA through a pipe | 5 copies -> 2, 1.0 -> 0.15 GB/s at 1080p24; upload 2.5 -> 0.5 ms | high [M/C] |
| Film on its own surface and thread | 0 copies at 4K60, UI can't delay it | medium: mpv does it, we haven't |

## 9. Risks
1. **We carry a patch to `ui`.** A new Blood version may break it. Keep it in one new file plus few hooks, test it in CI, offer it upstream.
2. **Stage 2 depends on compositors.** Firefox saw [more load on Mutter and KWin](https://bugzilla.mozilla.org/show_bug.cgi?id=1617498) when it offloaded video, some of it by its own mistakes [S]. A transparent full window over the film may prevent scanout. Test on real laptops early, before writing the rest of stage 2.
3. **Two routes (chip, CPU) and two windows (Wayland, X11) can differ** in colour and timing. Same tests for all, one table of colour numbers for shader and CPU.
4. The copy route was measured without scaling. In a window of another size, add about 2 to 5 ms for swscale [A].
5. wgpu ends the program on some errors (`wgpu_linux.c:620-622`): a broken picture size must be refused before it, and out of memory handled as `make_staging` does.

## 10. Order of work
1. UI loop: wait for the picture on a jump, no redraw for hidden controls (hours).
2. Test reader with one connection, for us and mpv.
3. Patch: planar upload, pass 1, copy route, feedback log. Then the helper's pool feeds it.
4. 10 bit, HDR to SDR, turned, bwdif.
5. A 200-line trial of the subsurface on a real Intel laptop. Decide stage 2 on its result.
