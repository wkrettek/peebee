# Walking through Peebee

The first two walks for [#532](https://github.com/wkrettek/peebee/issues/532), starting from `0bf8ca8`. The folders, the film and the subtitles are made up. All requests stayed on the test computer.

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

## Find a half-remembered film

I remembered “ree” and typed it in Search. On a 390 × 844 screen I pressed the words **Blue Reef** under the first card at (63, 446). Nothing happened. I tried the same words a little to the left. Nothing. Pressing the picture worked. In Jellyfin Web on the same test server the words opened the film, both here and in Movies.

| Before, after pressing the title | Same press with the change | Press Back |
| --- | --- | --- |
| ![The search remains open after the old press](press-before.png) | ![The film opens with its Play button](press-opens.png) | ![The same two results with the search intact](press-back.png) |

With the change on `470dc47` a press on the title and a press on the picture open the same page. The first and third pictures above are identical. I tried the words again at 1024 wide. At 1440 I tried Recently added as well as the second result in Search. In the Linux app at 1280 × 720 I went back to the results, used Tab to reach Blue Reef, and pressed Tab once more. I went straight to A Green Sea. Enter opened it and Escape [put me back on it](one-stop.png).

I repeated those steps and looked at 177 frames, aiming at one every 100 ms. The narrow recording caught [one frame with no results yet](search-wait.png) just after typing. Both films were there in the next frame. I saw no empty screen between opening a film and coming back.

## Stop at a film with a finger

A list of 45 films, all made for this walk. At 390 × 844 I touched Film 4 at (285, 691), swept up 68 pixels in one move and lifted my finger. After 100 ms I touched (285, 571) to stop the list. The old app took me into Film 4. With the change I could stop, choose Film 4 with another tap at (285, 408), then come back to the same place.

| Before, touching to stop | Same touch with the fix | A tap to choose |
| --- | --- | --- |
| ![Film 4 opens too soon](flick-opens.png) | ![The list stays open](flick-stops.png) | ![Film 4 opens on a separate tap](flick-choose.png) |

| 1024 × 768, stopped by Film 11 | 1440 × 900, stopped by Film 12 | Linux at 1280 × 720, back from Film 11 |
| --- | --- | --- |
| ![Film 11 in the list](flick-tablet.png) | ![Film 12 in the list](flick-wide.png) | ![The same position after a wheel and click](flick-linux.png) |

I used the browser's own event times in these recordings. The three web strokes took 45, 63 and 70 ms. In each recording the frame after Back was byte for byte the frame with the list stopped. The Linux app uses a wheel and a click here. I checked 184 frames across those four recordings, aiming at one every 100 ms, and saw no empty frame between the list and the film.

## Give one person just the family library

At 390 × 844 I tapped Settings, Users, Add user. The new person's permissions opened. I had to turn off **All libraries** at (328, 392) to see the individual switches. I turned on **Family** at (61, 442), went Back twice and signed out.

| Which libraries | Signed in as Junior | Searching for a film in Movies |
| --- | --- | --- |
| ![Only the Family switch is on](family-choose.png) | ![Moon Boat and Cloud Garden](family-home.png) | ![Blue Reef gives Nothing found](family-search.png) |

I changed the password in Settings, signed out and tried the old one. The name stayed and the password was cleared. With the new one the picture was identical, byte for byte, to the first Home for Junior. I checked that at all four sizes.

| Phone | 1024 × 768 | 1440 × 900 | Linux 1280 × 720 |
| --- | --- | --- | --- |
| ![Password changed](family-changed.png) | ![Old password refused](family-old.png) | ![The new password works](family-new.png) | ![The same two films in the app](family-linux.png) |

I recorded the 40 steps again, aiming at ten frames a second. Across the 851 frames I saw [a moment with nothing below the top bar](family-wait.png) on the way back in at 1024. The titles were in the next frame. When I repeated the phone walk without giving Junior any library, [the blank screen stayed](family-none.png). I could not tell whether to keep waiting. This was a local development build with #677, #682 and #686 together. All the accounts, films and passwords were made for this walk.

## A home with no libraries

I repeated the walk with all three library switches off. With the change the app says when it is still waiting for the libraries, then explains why there are none. Junior is told whom to ask. An administrator with a new server sees where to add the first library. The same Search as before still has its own answer.

| Before | After, same account and size |
| --- | --- |
| ![Blank under the top bar](family-none.png) | ![No libraries available and whom to ask](home-help.png) |

| 1024 × 768 | 1440 × 900 | Linux 1280 × 720 |
| --- | --- | --- |
| ![Narrow browser](home-help-tablet.png) | ![Wide browser](home-help-wide.png) | ![Linux app](home-help-linux.png) |

I looked through 521 frames at the same four widths as before. No title from the administrator's library showed up for Junior.

## Search while Home is opening

On Linux, four letters meant for Search turned up in the feedback form. I tried the same thing with the reply about feedback held back. I aimed at the centre of Search as soon as the libraries appeared, let the reply through and pressed where I had aimed. Then I typed “tren” for Deep Trench. I never pressed Send.

At 390 × 844, the box dropped a row. The point (182, 42) was now on Feedback. With room kept for the button from the start, the box stays on the second row and its centre (195, 94) stays safe to press.

| At 390 wide | Waiting | When the answer arrives | After typing |
| --- | --- | --- | --- |
| Before | ![Search beside the logo](ss-control-waiting.png) | ![Feedback takes that spot](steady-search-ready.png) | ![The words went into the report](ss-control-typed.png) |
| With room kept for Feedback | ![Search on its own line](steady-search-waiting.png) | ![Search still on its own line](steady-search-ready.png) | ![Deep Trench found](steady-search-typed.png) |

On Chrome, Firefox and Linux the old press hit Feedback at widths 1440, 1024, 520 and 390. At 519 the box moved but its old centre still worked. At 320 it stayed put. With the change, Search kept the same position and size and found the film in all 18 tries. Once Feedback appeared, all 18 screenshots of Home matched the old ones byte for byte.
