# Bloodfin: expected behaviour

This file says what Bloodfin must do. It comes before the code: nothing is implemented until its
behaviour is here and has an end-to-end test. `node e2e/check-spec.mjs` fails if an ID has no test
or a test cites an ID that isn't here.

## What is being built

| Part | What it is |
|---|---|
| **Server** | Speaks Jellyfin's HTTP API, so existing Jellyfin apps can use it. Runs ffmpeg and ffprobe as separate programs. |
| **Web client** | Runs in a browser, served by the server. |
| **Native client** | A Linux x86-64 desktop app. |

All three are written in Blood. The two clients share one interface and one set of behaviours.
The licence is GPLv3. The server is written from Jellyfin's API description and from how a running
Jellyfin behaves, not from its source code.

## What "passes on both" means

- **Server behaviours** run against real Jellyfin 12.4 and against Bloodfin. Jellyfin is the
  reference: if a test fails there, the test is wrong.
- **Client behaviours** run against the web client and the native client, with the same steps.

Tests use only what a user or another app can see: HTTP, the screen, mouse and keyboard. They never
read a database or call internal code.

## Where Bloodfin differs from Jellyfin on purpose

The test for each of these checks both answers: Jellyfin's on Jellyfin, ours on Bloodfin.

| ID | Case | Jellyfin 12.4 | Bloodfin | Why |
|---|---|---|---|---|
| DIFF-1 | Video file or subtitle requested without a token | sends it | 401 | Anyone who learns an item's ID could otherwise download the film |
| DIFF-2 | Deleting the only administrator | 500, and signs them out | 400, nothing changes | The refusal shouldn't have side effects |
| DIFF-3 | A subtitle track that doesn't exist | 500 | 404 | It's a wrong request, not a server fault |
| DIFF-4 | An HLS segment past the end | 200 | 404 | Same |
| DIFF-5 | Seeking straight into the last 5 s of a transcode | sends video from up to 3 s too early | exact | The picture should match the time shown |

---

## Server

### Setup

| ID | Behaviour |
|---|---|
| SETUP-1 | A new server reports `StartupWizardCompleted: false`, with no sign-in needed. |
| SETUP-2 | Until setup finishes, anyone who can reach the server may name the first user and finish setup. That user is an administrator. |
| SETUP-3 | Once setup finishes, every setup call answers 401 and creates nothing. |

### System

| ID | Behaviour |
|---|---|
| SYS-1 | `/System/Info/Public` gives a 32-digit hex ID, a version, and the product name `Jellyfin Server`. Apps refuse any other name. |
| SYS-2 | `/System/Ping` answers without a sign-in. `/System/Info` needs one. |
| SYS-3 | Paths are not case sensitive. Item IDs work with and without dashes. |
| SYS-4 | An unknown path is 404. A malformed ID is 400. Neither stops the server. |
| SYS-5 | After a restart, the server ID, sign-ins, libraries, item IDs and watch state are unchanged. |
| SYS-6 | Web pages from other origins may call the API (`Access-Control-Allow-Origin: *`). |
| SYS-7 | `/` redirects to the web client. |

### Signing in

| ID | Behaviour |
|---|---|
| AUTH-1 | The right name and password return a token, the user and a session. |
| AUTH-2 | User names are not case sensitive. Passwords are. |
| AUTH-3 | A wrong password and an unknown name both answer 401, with the same body. |
| AUTH-4 | A body that isn't JSON, or a request that names no device, is 400. |
| AUTH-5 | Calls that need a user answer 401 when the token is missing or made up. |
| AUTH-6 | The token is read from the `Authorization` header or the `ApiKey` query parameter. |
| AUTH-7 | Signing out ends that token at once. |
| AUTH-8 | Signing in again on a device ends that device's old token, and no other device's. |

### Users

| ID | Behaviour |
|---|---|
| USER-1 | An administrator can add a user. The new user is not an administrator. |
| USER-2 | An empty name, or one already taken in any case, is 400. |
| USER-3 | Only administrators may add or delete users, change libraries or start a scan. Others get 403. |
| USER-4 | Watch state and favourites belong to one user. Reading or changing another user's is 403. |
| USER-5 | Changing your password needs the current one (403 if wrong). The old password then stops working. |
| USER-6 | Deleting a user ends their sign-ins. |

### Libraries

| ID | Behaviour |
|---|---|
| LIB-1 | An administrator can add a library with a name, a kind (`movies` or `tvshows`) and folders. |
| LIB-2 | A folder that doesn't exist is 400, and the library is not added. |
| LIB-3 | Starting a scan answers at once, and the scan runs in the background. |
| LIB-4 | A scan adds new files and removes deleted ones. |
| LIB-5 | A rescan keeps the ID and watch state of files that haven't changed. |
| LIB-6 | A file that isn't really a video doesn't stop the scan. Everything else is still added. |
| LIB-7 | A film's name is its folder's name, and its year comes from the `(2019)` at the end. A show's name leaves the year out. |
| LIB-8 | Removing a library removes its items. The files on disk are never touched. |

### Browsing

| ID | Behaviour |
|---|---|
| BROWSE-1 | Each library is a view with a name and a kind. |
| BROWSE-2 | A library's direct children are films or shows, not episodes. |
| BROWSE-3 | Sorting by name ignores a leading "A", "An" or "The", and works in both directions. |
| BROWSE-4 | Sorting by year works. |
| BROWSE-5 | `startIndex` and `limit` return a window, with the full total. A window past the end is empty, not an error. |
| BROWSE-6 | Search finds part of a name in any case. |
| BROWSE-7 | Text in a search is never treated as a database query. |
| BROWSE-8 | One item gives its file, container, running time, and each video, audio and subtitle track. |
| BROWSE-9 | An unknown item is 404. |
| BROWSE-10 | "Latest" lists films and whole shows, never single episodes, and respects `limit`. |

### Shows

| ID | Behaviour |
|---|---|
| SHOW-1 | Seasons and episodes come back in order, numbered from the file names (`S01E02`). |
| SHOW-2 | Episodes can be limited to one season. |
| SHOW-3 | A show and a season count their unwatched episodes, and are watched when that reaches 0. |
| SHOW-4 | "Next up" gives the episode after the last one watched, across seasons. |
| SHOW-5 | "Next up" leaves out shows nobody has started and shows that are finished. |

### Images

| ID | Behaviour |
|---|---|
| IMG-1 | `poster.jpg` beside a film is its primary image. It needs no sign-in, because apps load it with plain image tags. |
| IMG-2 | An image that doesn't exist, or an unknown item, is 404. |

### Playing the original file

| ID | Behaviour |
|---|---|
| PLAY-1 | The file is sent byte for byte, with its type and length. |
| PLAY-2 | Byte ranges answer 206 with the exact bytes asked for, including open-ended and from-the-end ranges. |
| PLAY-3 | A range past the end is 416. |
| PLAY-4 | `HEAD` gives the length and no body. |
| PLAY-5 | An unknown item is 404. |
| PLAY-6 | Several viewers can read different parts of one file at the same time. |

### Choosing how to play

| ID | Behaviour |
|---|---|
| PICK-1 | If the device says it can play the container and codecs, it is told to play the file directly. |
| PICK-2 | If it can't, it is given an HLS address and told not to play the file directly. |
| PICK-3 | A file above the device's bitrate limit is transcoded. |
| PICK-4 | A device can ask for transcoding even when it could play the file. |
| PICK-5 | If the device can neither play the file nor accept a transcode, both are reported as unsupported. |

### Transcoding (HLS)

| ID | Behaviour |
|---|---|
| HLS-1 | The stream is H.264 video and AAC audio, and lasts as long as the original, within 0.7 s. |
| HLS-2 | The playlist lists the whole film from the start, so a player can seek anywhere. |
| HLS-3 | Asking for a late segment first works, and its timestamps match its place in the film. |
| HLS-4 | Two viewers can transcode the same film at different places without disturbing each other. |
| HLS-5 | When a viewer stops, their temporary files are gone within 15 s. |
| HLS-6 | The playlist needs a sign-in. |

### Subtitles

| ID | Behaviour |
|---|---|
| SUB-1 | A text subtitle inside a video is served as WebVTT, with its original text and times within 0.1 s. |

### Watch state

These rules are Jellyfin's, measured on 12.4. "Stop" is where the viewer stopped, as a share of the
running time.

| ID | Behaviour |
|---|---|
| WATCH-1 | Marking watched or unwatched sticks, and clears any resume point. Marking a show or season marks all its episodes. |
| WATCH-2 | Favourites can be set, listed and cleared. |
| WATCH-3 | Films of 5 minutes or more: a stop before 5% keeps nothing, a stop from 5% to 90% keeps the resume point, a stop after 90% marks it watched. |
| WATCH-4 | Anything under 5 minutes never has a resume point. A stop before 5% keeps nothing, and any later stop marks it watched. |
| WATCH-5 | Progress reports save the resume point while playing, so a crash loses little. |
| WATCH-6 | "Continue watching" lists items with a resume point, most recent first. |
| WATCH-7 | Starting to play adds one to the play count. |
| WATCH-8 | Rewatching something keeps it watched, and gives it a resume point too. |
| WATCH-9 | Reports need a sign-in. |

---

## Clients

The same behaviours hold for web and native. **Quoted names are exact**: they're the control's text and
the name a screen reader gives, and the tests find controls by them.

### Starting and signing in

| ID | Behaviour |
|---|---|
| APP-1 | With no saved sign-in, the first screen has "Name", "Password" and "Sign in". The native client also has "Server". The web client uses the server it came from. |
| APP-2 | The password is never shown, on screen or to a screen reader. |
| APP-3 | A wrong name or password shows "Wrong name or password", keeps the name, and stays there. |
| APP-4 | If the server can't be reached, "Can't reach the server" appears with "Try again". The client doesn't freeze or close. |
| APP-5 | After signing in, closing and reopening the client goes straight to the home screen. |
| APP-6 | "Sign out" returns to the sign-in screen, ends the token on the server, and is remembered after reopening. |
| APP-7 | If the token stops working, the client returns to the sign-in screen and says "Please sign in again". |

### Finding something to watch

| ID | Behaviour |
|---|---|
| APP-10 | Home has a button for each library, then "Continue watching", "Next up" and "Recently added". A row with nothing in it is not shown. |
| APP-11 | Opening a film library lists every film, sorted by name. |
| APP-12 | Titles leave out the year from the folder name: "Red Tide", with 2019 shown separately. |
| APP-13 | "Search" lists matches as you type. With none, it says "Nothing found". |
| APP-14 | A film's page shows its title, year and running time, with "Play", "Mark watched" and "Favourite". With a resume point it also has "Resume from 1:40". |
| APP-15 | "Mark watched" and "Favourite" change at once to "Mark unwatched" and "Unfavourite", and the server agrees. |
| APP-16 | A show's page lists its seasons and episodes in order. Choosing an episode opens its page. |
| APP-17 | A film with a poster shows it. One without shows its title in the poster's place. |
| APP-18 | "Back" and the Escape key return to the previous screen. |

### Playing

| ID | Behaviour |
|---|---|
| APP-20 | "Play" fills the window with the film. The picture is really the film's, and the time moves forward. |
| APP-21 | A file the client can't decode itself plays all the same, transcoded by the server. |
| APP-22 | "Pause" stops the picture and the time. "Play" continues from the same place. The space bar does both. |
| APP-23 | "Forward 10 seconds" and "Back 10 seconds", and the right and left arrow keys, move the time, and it keeps playing from there. |
| APP-24 | "Resume from 1:40" starts there, within 2 s. |
| APP-25 | Leaving the player with "Back" or Escape saves the place. The film's page then offers to resume. |
| APP-26 | At the end, the player closes, the film's page returns, and the film is marked watched. |
| APP-27 | "Subtitles" turns them on and off. The right line shows at the right time. |
| APP-28 | If playback fails, "Can't play this" appears with "Back". A black screen is never the only sign. |

### Using it

| ID | Behaviour |
|---|---|
| APP-30 | Everything can be done with the keyboard alone, and the focused control is visible. |
| APP-31 | Every control has a name and a role that a screen reader can read. |
| APP-32 | It is usable from 480 × 640 to 1920 × 1080: no control is cut off or out of reach. |

---

## How the tests see the clients

| | Web | Native |
|---|---|---|
| Runs in | Chrome | A virtual X11 display, with software Vulkan |
| Clicks and typing | Real browser input | Real X11 input (`xdotool`) |
| Finds controls by | The page's accessibility tree | The same tree, written to the file named by `--a11y-file` |
| Checks the picture by | Screenshot | Screenshot |

Each test film is one flat colour, so a screenshot proves which film is on screen.

`--a11y-file` only writes the names, roles, values and positions of controls. It can't control the
client, and never includes a password.

## Not covered by these tests

- **Sound.** Tests check that the audio track is sent, not that it is heard.
- **Real graphics cards, Wayland, and hardware video decoding.** These need a real machine.
- **Browsers other than Chrome.**
- **Existing Jellyfin apps.** They should work, but none is driven by these tests yet.

## Not specified yet

Each needs its own section here before any code: music, photos and live TV; collections and playlists;
online metadata; extracted or resized images; image-based subtitles; choosing audio tracks and quality; hiding the player's controls
while a film plays;
HDR; hardware transcoding; live updates over WebSocket; remote control and SyncPlay; Quick Connect;
plugins; the admin dashboard; intro skipping and trickplay; parental controls; mobile, TV, macOS and
Windows clients.
