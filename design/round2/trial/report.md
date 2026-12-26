# Trial of the player's core: measured numbers
Machine: 2 cores Xeon 2.1 GHz (VM, AVX-512), no graphics chip. Times ms, middle / 1 in 20 / worst.
## 1. FFmpeg
Source: 8.1.4 from ffmpeg.org, signature good (key FCF9 86EA ... D676 58D8), sha256 8155bdaf...f04bac. GitHub's codeload answers too. (9.1 is the newest of all; the task asked for 7.1/8.x.)
Built static with nasm, short list of stable/report.md section 4 (without dav1d: Ubuntu ships no static one): configure 7.6 s, make -j2 140 s. LGPL.
Encoding note: k5.mp4's encode took 5 min 30 s, 30 s over the 5 minutes allowed; later ones are split.
## 2. Jumps so far (picture in memory, not on screen; 200 random jumps, same goals for each setting; machine otherwise idle)
"find" = flush + seek + keyframe packet read. "first" = keyframe picture. "pics" = packets given to the decoder. WRONG = against a straight 1-thread decode, by time and by hash.
direct.mp4 is **Constrained Baseline** (no CABAC, no B): the design's numbers came from an easy film.
```
direct.mp4: 1 thread first 6.0/9.0/14.5 exact 109/239/273; 2 frame threads 8.1/14.1/21.7, 78/172/236; 3: 9.5/12.8/16.4, 81/145/164; 2 slice threads 5.6/8.4/13.7, 101/214/250; 0 wrong
k5.mp4 (High, CABAC, 3 B, open GOP, 5 s, 8.1 Mbit/s, SYNTHETIC with very large keyframes, 548 KB: pessimistic for 'first'):
threads=1                                  find   0.3/  0.4 | first 101.8/127.1/153.6 | exact  528.5/1169.6/1523.3 | pics  54/119 | ms/pic 9.71 | cpu/jump 571 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 7 copyfail 0 | load 1.62 115s
threads=2                                  find   3.6/ 17.3 | first  88.0/123.9/182.6 | exact  377.5/ 736.8/ 822.4 | pics  55/120 | ms/pic 6.65 | cpu/jump 661 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 8 copyfail 0 | load 1.09 80s
threads=3                                  find   7.0/ 21.8 | first  93.5/140.3/222.1 | exact  392.5/ 776.2/ 881.7 | pics  56/121 | ms/pic 6.87 | cpu/jump 685 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 9 copyfail 0 | load 1.53 84s
threads=2 skip=1                           find   3.7/ 16.7 | first  88.8/120.0/171.5 | exact  312.9/ 589.7/ 701.7 | pics  55/120 | ms/pic 5.49 | cpu/jump 479 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 8 copyfail 0 | load 2.17 66s
threads=3 skip=1                           find   8.2/ 22.6 | first  92.2/124.3/181.7 | exact  330.5/ 636.0/ 727.6 | pics  56/121 | ms/pic 5.80 | cpu/jump 481 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 9 copyfail 0 | load 1.51 71s
threads=2 lf=1                             find   4.3/ 19.3 | first  91.3/122.7/173.5 | exact  360.7/ 716.6/ 835.3 | pics  55/120 | ms/pic 6.41 | cpu/jump 625 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 9 copyfail 0 | load 1.70 77s
threads=2 skip=1 first=2                   find   3.6/ 16.0 | first  72.0/ 94.1/161.8 | exact  358.5/ 628.4/ 716.0 | pics  56/121 | ms/pic 6.25 | cpu/jump 517 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 9 copyfail 0 | load 1.32 76s
threads=2 skip=1 first=3                   find   4.0/ 16.9 | first  85.7/128.3/173.5 | exact  317.7/ 575.0/ 731.8 | pics  55/120 | ms/pic 5.50 | cpu/jump 523 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 9 copyfail 0 | load 1.29 66s
threads=2 skip=1 first=1                   find   2.9/ 16.1 | first  71.3/ 91.0/158.5 | exact  361.6/ 617.6/ 787.6 | pics  56/121 | ms/pic 6.12 | cpu/jump 503 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 2 lead 0 | slots 9 copyfail 0 | load 1.90 75s
Controls and pure decoding (lf=2 skips the loop filter everywhere and MUST be wrong; it is, so the hash check works):
  WRONG jump 0 goal 2535636: got 2535424 want 2535424, hash differs, first ok (key 2523136)
  WRONG jump 1 goal 1162841: got 1162752 want 1162752, hash differs, first ok (key 1124864)
  WRONG jump 2 goal 1417311: got 1417216 want 1417216, hash differs, first ok (key 1398784)
threads=2 lf=2                             find   3.3/ 14.8 | first  87.5/111.6/144.9 | exact  373.3/ 699.0/ 772.8 | pics  66/121 | ms/pic 6.00 | cpu/jump 640 | WRONG pts 0 hash 96 first 0 fail 0 | err 0 redo 0 back 1 lead 0 | slots 8 copyfail 0 | load 1.63 39s
threads=2 fast=1                           find   4.0/ 15.8 | first  88.5/117.0/151.7 | exact  447.5/ 758.9/ 873.2 | pics  66/121 | ms/pic 6.76 | cpu/jump 738 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 1 lead 0 | slots 8 copyfail 0 | load 1.65 44s
threads=2 skip=1 naive=1                   find   4.0/ 16.9 | first  86.8/116.6/142.3 | exact  358.6/ 687.6/ 715.0 | pics  66/121 | ms/pic 5.61 | cpu/jump 533 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 1 lead 0 | slots 8 copyfail 0 | load 1.54 37s
straight threads=1                  500 packets 500 pictures: 10.24 ms a packet, cpu 10.24, demux 0.040, load 1.64
straight threads=2                  500 packets 500 pictures: 6.63 ms a packet, cpu 11.30, demux 0.030, load 1.67
straight threads=3                  500 packets 500 pictures: 6.64 ms a packet, cpu 11.16, demux 0.029, load 1.86
straight threads=1 skip=1           500 packets 260 pictures: 7.53 ms a packet, cpu 7.52, demux 0.028, load 1.86
straight threads=1 lf=1             500 packets 500 pictures: 9.69 ms a packet, cpu 9.64, demux 0.030, load 1.79
straight threads=1                  500 packets 500 pictures: 2.39 ms a packet, cpu 2.36, demux 0.021, load 1.72
straight threads=2                  500 packets 500 pictures: 1.67 ms a packet, cpu 2.93, demux 0.023, load 1.72
straight threads=3                  500 packets 500 pictures: 1.67 ms a packet, cpu 2.71, demux 0.023, load 1.72
glance films/k5.mp4: 200 keyframes, 548 KB each, ms 64.6/77.3/89.8 = 16 a second, wrong 0 fail 0, load 1.56
glance /tmp/peebee-jumps/direct.mp4: 200 keyframes, 134 KB each, ms 5.6/8.2/14.1 = 165 a second, wrong 0 fail 0, load 1.56
```
## 3. Other films (100 jumps each)
```
k5.ts:
threads=2 skip=1                           find   9.4/ 21.7 | first  89.1/109.9/132.5 | exact  345.2/ 596.8/ 658.7 | pics  66/121 | ms/pic 5.17 | cpu/jump 484 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 227 lead 0 | slots 8 copyfail 0 | load 1.19 34s
threads=2 skip=1 hint=1                    find   2.5/ 14.2 | first  80.7/100.3/115.3 | exact  325.9/ 537.9/ 623.0 | pics  66/121 | ms/pic 4.75 | cpu/jump 442 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 8 copyfail 0 | load 1.30 31s
k5.mkv:
threads=2 skip=1                           find   2.7/ 14.2 | first  77.4/ 99.6/113.5 | exact  311.1/ 536.6/ 611.1 | pics  66/121 | ms/pic 4.69 | cpu/jump 434 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 8 copyfail 0 | load 1.29 31s
threads=2 skip=1 naive=1                   find   2.0/ 13.5 | first  78.7/ 98.4/117.6 | exact  307.4/ 557.7/ 592.1 | pics  66/121 | ms/pic 4.61 | cpu/jump 424 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 8 copyfail 0 | load 1.26 30s
repack.mkv
threads=2                                  find   0.7/  2.2 | first   7.0/  9.6/ 11.4 | exact   56.6/ 108.6/ 158.4 | pics  46/ 93 | ms/pic 1.20 | cpu/jump 105 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 4 copyfail 0 | load 1.35 6s
threads=2 skip=1                           find   0.4/  2.4 | first   7.2/  9.8/ 13.7 | exact   59.3/ 123.5/ 159.5 | pics  46/ 93 | ms/pic 1.31 | cpu/jump 114 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 4 copyfail 0 | load 1.40 6s
convert.avi
threads=2                                  find   0.1/  1.6 | first   6.8/ 10.0/ 13.8 | exact   53.5/ 105.7/ 115.2 | pics  47/ 94 | ms/pic 1.07 | cpu/jump 93 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 4 copyfail 0 | load 1.42 5s
threads=2 skip=1                           find   0.2/  2.0 | first   7.3/ 10.4/ 11.4 | exact   50.5/ 100.4/ 107.7 | pics  47/ 94 | ms/pic 1.09 | cpu/jump 95 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 4 copyfail 0 | load 1.38 5s
record.ts
threads=2                                  find   5.0/ 13.4 | first  12.5/ 21.0/ 27.2 | exact   66.8/ 143.9/ 174.4 | pics  46/ 93 | ms/pic 1.50 | cpu/jump 123 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 199 lead 0 | slots 4 copyfail 0 | load 1.35 7s
threads=2 hint=1                           find   0.9/  2.8 | first   7.9/ 11.3/ 12.6 | exact   61.3/ 118.3/ 173.6 | pics  46/ 93 | ms/pic 1.32 | cpu/jump 113 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 4 copyfail 0 | load 1.40 7s
threads=2 skip=1 hint=1                    find   0.4/  3.0 | first   7.4/ 11.5/ 13.0 | exact   61.9/ 151.7/ 167.0 | pics  46/ 93 | ms/pic 1.39 | cpu/jump 117 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 4 copyfail 0 | load 1.50 7s
--- k10: 60 s, softer synthetic, keyframes up to 10 s; hevc: 30 s, Main 10, x265 ultrafast
 19:55:22 up  1:48,  0 user,  load average: 4.12, 2.75, 2.04
films/k10.mp4: h264 1920x1080 yuv420p, 1440 packets 1440 pictures 7 keyframes, longest gap 10.00 s, avg 8.57 s, 8.2 Mbit/s, bad 0, out of order 0, same as the one before 0, reorder 2, straight+hash 14.6 s
glance films/k10.mp4: 100 keyframes, 429 KB each, ms 68.7/96.2/103.0 = 15 a second, wrong 0 fail 0, load 4.52
films/hevc.mp4: hevc 1920x1080 yuv420p10le, 720 packets 720 pictures 6 keyframes, longest gap 5.00 s, avg 4.99 s, 6.2 Mbit/s, bad 0, out of order 0, same as the one before 0, reorder 2, straight+hash 14.9 s
glance films/hevc.mp4: 100 keyframes, 253 KB each, ms 69.1/96.1/104.0 = 16 a second, wrong 0 fail 0, load 5.72
```
```
k10
threads=2                                  find   5.4/ 29.9 | first 141.1/179.2/199.4 | exact 1164.0/3066.6/3144.6 | pics  83/214 | ms/pic 14.34 | cpu/jump 981 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 0 lead 0 | slots 8 copyfail 0 | load 4.71 59s
hevc
threads=2                                  find   3.6/ 28.1 | first  95.9/181.3/185.4 | exact  762.3/2028.1/2147.6 | pics  46/116 | ms/pic 15.28 | cpu/jump 724 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 1 lead 0 | slots 8 copyfail 0 | load 5.27 33s
threads=2 skip=1                           find   3.8/ 19.6 | first  96.3/190.8/192.4 | exact  521.9/1115.6/1124.5 | pics  46/116 | ms/pic 10.30 | cpu/jump 499 | WRONG pts 0 hash 0 first 0 fail 0 | err 0 redo 0 back 1 lead 0 | slots 8 copyfail 0 | load 4.82 22s
```
**k10 and hevc jump numbers above are DISTURBED** (load 4 to 5: another builder's clang, blood and ffmpeg). Use only their 0 wrong; real times are lower. k10 with NONREF hit the time limit: not measured.
direct.mp4 and repack.mkv hold similar pictures, yet gave 78/172 (200 jumps) and 57/109 (100 jumps): expect about 30% spread between runs.
## 4. Static helper
9.8 MB stripped (2.9 xz); fully static with glibc 10.9 MB (3.2 xz). Start + open H.264 decoder + exit, 200 times: 1.8/2.1/2.6 and 1.1/1.6/1.9. /bin/true: 1.3/1.5. No dav1d, no sandbox, no film opened.
## 5. Correctness
About 4,200 jumps over 8 files in the settings meant to be exact: 0 wrong by time, 0 by hash, 0 wrong first pictures, 0 failed. At most 200 different places per film; goals repeat between settings.
Control lf=2: 96 of 100 hashes wrong, so the check does catch errors. Truth is the same library's own straight decode, not a second decoder.
NONREF rule used: skip only packets more than 3 picture lengths before the goal; if a skipped time turns out later than the answer, do the jump again without skipping (never needed here).
## 6. Not done
4K, two processes, drain at target, k10 NONREF, k10 on a quiet machine, FFmpeg 6.1 compared with 8.1. trial.c has a `proc` mode, never run.
