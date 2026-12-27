# Peebee 0.1.0 screen review

![Home with four films and episodes to continue, followed by a row of recently added titles](591/readme-home.png)

[Phone layout](591/readme-phone-home.png) · [Narrow layout](591/after-home-web-320.png) · [Settings](591/after-settings-web-390.png)

## iPhone simulator

The [native iOS test on 0.1.0](https://github.com/wkrettek/peebee/actions/runs/52091904335/job/161098060225) at `8f17ac4` added a server, signed in, opened the [Movies library](63/3-library.png), played [a film without artwork](63/4-film.png) and reopened the app. The [test film](63/5-playing.png) shows a solid blue frame.

The first screen below shows that initial launch. The four views of *Long Drift* come from [a second run on an iPhone 16 Pro simulator](https://github.com/wkrettek/peebee/actions/runs/52119068281/job/161159474640). It used the same 0.1.0 app and server code with a sample poster and a saved position of 2:40.

| First launch | First play |
|---|---|
| ![Choose a server with the gold Add server button](63/0-servers.png) | ![Long Drift with a centered red Play button and the three actions below it](63/play.png) |

### Coming back to a film

Resume picked up at 2:40. Play started at the beginning. All five buttons kept their positions through Mark watched and Undo. The restored screen matched the original pixel for pixel.

![The iPhone controls at first play, with a saved time, after marking the film watched and after Undo. The gold Resume and Play buttons change to strawberry-red Play and Undo, then change back.](63/film-controls.png)

Full iPhone screens · [First play](63/play.png) · [Saved at 2:40](63/resume.png) · [Marked watched](63/watched.png) · [After Undo](63/restored.png)

### iPhone player preview

[This iPhone 16 Pro simulator run](https://github.com/wkrettek/peebee/actions/runs/52101782147) shows the [player controls](https://github.com/wkrettek/peebee/pull/676) and [landscape buttons](https://github.com/wkrettek/peebee/pull/684) on `next-0.2`. Both are separate from the 0.1.0 candidate. The solid blue frame is the test film.

| [Before the fix](https://github.com/wkrettek/peebee/actions/runs/52086835946) | Playing | Paused |
|---|---|---|
| ![An empty red circle, two identical 10s and no Back arrow](63/player-before.png) | ![Pause between the two arrows for jumping ten seconds, with Back at the top left](63/playing.png) | ![Play in the same circle after tapping Pause](63/paused.png) |

[Home with the saved position](63/home.png) · [Back above the artwork](63/art.png) · [Film controls in landscape](63/landscape.png)

## Play and resume

These two views show the same film at 320 pixels wide. Once you’ve started watching, the gold button shows your position. The smaller Play button starts from the beginning.

| First play | Coming back |
|---|---|
| ![Copper Sky with a centered strawberry red Play button](532/play-320.png) | ![Copper Sky with a red progress line, Resume from 0:20 and a separate Play button](532/resume-320.png) |

[Resume at 390 pixels](532/resume-390.png) · [Linux at 480 pixels](532/linux-resume-480.png) · [Widescreen](591/after-native-film-1280.png) · [Episode](591/after-web-episode-1024.png)

Even a long saved time stays readable. [At 300 pixels](532/long-time-300.png), Play moves down a row. [At 320 pixels](532/long-time-320.png) and [in landscape](532/long-time-568.png), both buttons fit side by side.

### A short phone

In this [web preview for `next-0.2`](https://github.com/wkrettek/peebee/commit/76da5fc5bacb17cbd7a44ac6d8c472d9f7ba96baf7c9474fd905a17f61b3621c), a long saved time needs a row of its own. At 295 × 660, Add to a list used to show just 19 pixels. A slightly smaller poster leaves all 44 pixels available to tap. The two sentences above Play fit where the progress bar was.

| Before | Resume | Marked watched |
|---|---|---|
| ![Bottom of Add to a list cut off](532/portrait-before.png) | ![Full saved time above a separate Play button and three library actions](532/portrait-saved.png) | ![Red Play and Undo exactly where Resume and Play were](532/portrait-watched.png) |

At 280 × 520, [Resume](532/small-saved.png) and [the watched screen](532/small-watched.png) still leave every label in view. At [320 × 568](532/small-pair.png) the two playback buttons fit side by side again.

### Turning a phone sideways

This [preview for `next-0.2`](https://github.com/wkrettek/peebee/commit/8848233c49347b8ac2db8f6bc3f7632fdb9f3e9ae9d128f6dd8a1faf5fd6e408) is separate from the 0.1.0 candidate. At 520 × 300, the web app now leaves 44 pixels for each button in the bottom row. It used to show only 28.

| Before | After |
|---|---|
| ![The bottom row is cut off at the lower edge](532/short-before.png) | ![Both rows fit above the bottom edge](532/short-after.png) |

At 750 × 381 the [earlier layout](532/wide-before.png) switched to smaller desktop buttons. Both rows now line up with the red bar. Mark watched and Undo swap the labels without moving the targets.

| Saved at 2:40 | Marked watched |
|---|---|
| ![Resume and Play in a row above three full height buttons](532/wide-resume.png) | ![The red Play button and Undo in the same two places](532/wide-watched.png) |

### Undo a watched film

Mark watched replaces the progress bar with your saved time. Play takes the place of Resume and Undo goes where Play was. Tap Undo and you can pick up at 2:40.

| Before tapping Mark watched | After tapping Mark watched |
|---|---|
| ![Gold Resume from 2:40 and a separate Play button on Long Drift](532/undo-resume.png) | ![Strawberry red Play and Undo directly above the same three library buttons](532/undo-play.png) |

These are from the web app at 390 pixels wide with touch enabled. [The earlier layout moved the buttons up](532/undo-before.png). [Playback after Undo and Resume](532/undo-playing.png) starts at the saved time.

## Find a film

| Before | After |
|---|---|
| ![A single poster in a row on a 320 pixel screen](532/before-320.png) | ![Two equally spaced posters on the same screen](532/films-320.png) |

[390 pixels](532/films-390.png) · [Linux at 480 pixels](532/linux-480.png) · [1024 pixels](532/films-1024.png) · [1440 pixels](532/films-1440.png)

### Sort and filter

On a small screen, Show all gets its own line. When the choices are open, the new line appears below them so you can tap the same option again to turn it off.

| Before at 320 pixels | After at 320 pixels | At 390 pixels |
|---|---|---|
| ![Show all runs off the right edge](532/filters-before-320.png) | ![The full Show all button below Sort and Filter](532/filters-320.png) | ![All three buttons fit on one line](532/filters-390.png) |

[Before selecting Unwatched](532/filters-idle-320.png) · [After selecting Unwatched](532/filters-open-320.png)

## Watch

![Playback controls in the Linux app](591/after-player-native-1280.png)

[Phone controls](591/after-player-web-390.png) · [Seek preview](591/after-player-web-seek-568.png) · [Captions](591/after-player-web-cc-390.png)

### A narrow player

At 280 × 520 in the browser, the right edge cut 12 pixels off Subtitles and 10 off Quality when the film had two audio tracks. In this preview for `next-0.2`, both buttons keep their full 44 × 44 area. The margins grow with the window until they reach 24 pixels on each side.

| Before | After |
|---|---|
| ![The captions and quality icons touch the right edge](532/player-before.png) | ![Both controls fit in line with Full screen](532/player-after.png) |

[Change audio](532/player-audio.png) · [Choose a lower bitrate](532/player-quality.png)

### When a film keeps stopping

In [this preview for `next-0.2`](https://github.com/wkrettek/peebee/issues/693), the second interruption brings up Try lower quality. Original stays selected until you choose a smaller stream. If the film starts again, the shortcut stays in the same place for three more seconds of playback, even when a subtitle ends.

| Second interruption | Playing again | Quality |
|---|---|---|
| ![Loading and a gold Try lower quality button above a caption](693/loading.png) | ![The caption has disappeared and the button has stayed still](693/playing.png) | ![A higher bitrate film with Original selected and seven smaller options](693/choose.png) |

At 520 × 300, you can read both lines of subtitles while you change quality. The eight choices fit in two rows of four. On a [280-pixel screen](693/compact.png), the rows hold three, three and two.

| On the second stop | Choosing a rate |
|---|---|
| ![The shortcut sits above the captions and timeline](693/wide.png) | ![Two subtitle lines above two rows of quality buttons](693/wide-choices.png) |

### Styled subtitles

Same MP4, same separate ASS subtitle file, same Jellyfin 12.4 server. In the 0.1.0 browser, Jellyfin draws faint words at the top of the picture and the Subtitles button is disabled. With the [new subtitle setting](https://github.com/wkrettek/peebee/pull/726) in the preview for `next-0.2`, the film plays directly. The app shows both lines as plain text and you can turn them off.

| 0.1.0 | Subtitles on | Subtitles off |
|---|---|---|
| ![Faint text at the upper edge and an inactive Subtitles button](119/before.png) | ![Two lines of white text on a dark background above the controls](119/wide-on.png) | ![The same paused film with the text switched off](119/wide-off.png) |

The [quality buttons](https://github.com/wkrettek/peebee/pull/723) fit in [two equal rows at 320 × 568](119/rates-320.png) or [one row at 520 × 300](119/rates-520.png). Both lines of text stay in view. These screenshots are from Chromium.

The [native iPhone 16 Pro simulator run](https://github.com/wkrettek/peebee/actions/runs/52114086257/job/161155283977) used Peebee as the server. The test paused the blue sample video, found each subtitle line by its accessibility label, then turned both off. Only the two lines and the gold indicator under the Subtitles button changed.

| iPhone with subtitles | After tapping Subtitles |
|---|---|
| ![Two centered lines below the blue frame, above the timeline](119/iphone-on.png) | ![The same paused frame at 0:02 with both lines hidden](119/iphone-off.png) |

## First launch

On a new install, Add server stays under your finger as servers appear below it. These Linux windows are 390 pixels wide.

| Before discovery | With nearby servers |
|---|---|
| ![The Peebee logo and centered Add server button](532/first-linux-390.png) | ![The same button above the Living Room, Library and Cinema servers](532/nearby-linux-390.png) |

[Previous layout in the shared renderer](532/first-before-390.png) · [Landscape](532/nearby-linux-568.png) · [Desktop](532/first-linux-1280.png) · [Add server form](532/add-form-390.png)

## Sign in

| Choose a saved server | Sign in on Linux |
|---|---|
| ![Linux server list with one offline server and an Add server button](607/linux-choose.png) | ![Sign-in form for a saved server](607/linux-login.png) |

| After a mistake | First corrected letter | Waiting for the reply |
|---|---|---|
| ![A wrong password clears the password field and keeps the name](578/error-320.png) | ![The message clears when the password changes](578/edit-320.png) | ![Signing in appears without moving the button](578/again-320.png) |

[Previous warning behavior](578/before-320.png) · [Small server list](607/shared-choose-320.png) · [Landscape](607/shared-choose-568.png) · [Remove a server](607/linux-remove.png) · [First setup](591/after-setup-welcome-390.png)

## Give feedback

Cancel now fits on a second row at 320 pixels. The preview opens below the buttons, so the next press lands in the same place.

| Before | Ready to type | Checking the draft |
|---|---|---|
| ![The right edge cuts through Cancel](530/before-320.png) | ![All three controls fit on a narrow screen](530/form-320.png) | ![The complete draft and version below the buttons](530/preview-320.png) |

[Landscape after scrolling](530/landscape.png) · [Linux at 480 pixels](530/linux-480.png)

### Feedback settings

All three buttons fit inside the form at 320 pixels. At 280 pixels, Cancel gets a row of its own.

| Before | 320 pixels | 280 pixels |
|---|---|---|
| ![Cancel extends past the edge](530/settings-before-320.png) | ![Three complete buttons in one row](530/settings-320.png) | ![Cancel moves to the next row](530/settings-280.png) |

The library and accounts are fictional. Phone layouts were captured in the web app and the shared client renderer. Linux views were captured in the desktop app. An iPhone device check is still outstanding.
