# Picking a folder and playing a film

Two walks for [#532](https://github.com/wkrettek/peebee/issues/532), starting from `0bf8ca8`. The folders, the film and the subtitles are made up. All requests stayed on the test computer.

## Add a library

I opened Movies and pressed Add library straight away, with the server's reply held back. I intercepted the request. Before the change, the app sent the parent folder. With the change, it sent nothing until I pressed again with Movies open. Only Movies went through. The same check passed at all four sizes below.

| Before | While the folder opens | Once the folder is open |
| --- | --- | --- |
| ![The old button still offers the parent](before.png) | ![The new button is dimmed and the path says Movies is opening](opening.png) | ![The button is active with Movies selected](chosen.png) |

| Web, 390 | Web, 1440 | Linux, 1280 |
| --- | --- | --- |
| ![Narrow screen](narrow.png) | ![Wide screen](wide.png) | ![Linux](linux.png) |

## In the player

On the unchanged candidate I used the pictures and pointer. The clip runs for 6:40 and carries its own clock, two sound tracks and a line of subtitles. The only thing I had to look for was the sound track menu. On the narrow screen its waveform is one row below CC. The speaker on the left controls the volume.

| Change the sound | Ten seconds back from 0:54 | Press the middle |
| --- | --- | --- |
| ![English and German sound choices](sound.png) | ![Clock at 44 seconds](back.png) | ![The clock and slider agree at 3:20](half.png) |

| Leave the film, web at 1024 | Come back, web at 1440 | Open Audio again on Linux |
| --- | --- | --- |
| ![Resume from 3:20](resume.png) | ![The clip reads 3:20.3](again.png) | ![German still selected with English captions visible](selected.png) |

Every size showed Resume from 3:20, and the film came back there with German and captions. I switched captions off and on because this sidecar started on. On repeating the same presses I recorded 865 frames in all, aiming for one every 100 ms. Some browser captures took longer. During the sound switch [Chrome briefly showed Loading](loading.png) with the controls still visible. The Linux recording kept the picture.
