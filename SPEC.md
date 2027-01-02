# Peebee: expected behaviour

This file says what Peebee must do. It comes before the code: nothing is implemented until its
behaviour is here and has an end-to-end test. `node e2e/check-spec.mjs` fails if an ID has no test
or a test cites an ID that isn't here.

## What is being built

| Part | What it is |
|---|---|
| **Server** | Speaks Jellyfin's HTTP API, so existing Jellyfin apps can use it. Runs ffmpeg and ffprobe as separate programs. |
| **Web client** | Runs in a browser, served by the server. |
| **Native client** | A desktop app for Linux x86-64 and macOS arm64. The Mac app includes the Peebee icon and decoder. |

All three are written in Blood. The two clients share one interface and one set of behaviours.
The licence is GPLv3. The server is written from Jellyfin's API description and from how a running
Jellyfin behaves, not from its source code.

## Time to video

**Time to video (TTV) is a critical metric.** It is the time from a click that should play a video to its
first moving picture: Play, Resume, a jump or the next episode. The video must play as soon as possible
after every such click. Whatever can be fetched or decoded before the click is, and nothing that can wait
comes before the picture. A change that makes TTV longer is a bug.

## What "passes on both" means

- **Server behaviours** run against real Jellyfin 12.4 and against Peebee. Jellyfin is the
  reference: if a test fails there, the test is wrong.
- **Client behaviours** run against the web client and the native client, with the same steps.

Tests use only what a user or another app can see: HTTP, the screen, mouse and keyboard. They never
read a database or call internal code.

## Where Peebee differs from Jellyfin on purpose

Jellyfin is the reference, but not for its bugs. When testing turns one up, we fix it in Peebee and
record it here. Each test checks both answers, so this table can't drift from the truth: Jellyfin's
on Jellyfin, ours on Peebee. If a later Jellyfin fixes one, its test fails and the row goes.

| ID | Case | Jellyfin 12.4 | Peebee | Why |
|---|---|---|---|---|
| DIFF-1 | Video file or subtitle requested without a token | sends it | 401 | Anyone who learns an item's ID could otherwise download the film |
| DIFF-2 | Deleting the only administrator | 500, and signs them out | 400, nothing changes | A refusal shouldn't have side effects |
| DIFF-3 | A subtitle track that doesn't exist | 500 | 404 | It's a wrong request, not a server fault |
| DIFF-4 | An HLS segment past the end | 200 | 404 | Same |
| DIFF-5 | Seeking straight into the last 5 s of a transcode | sends video from up to 3 s too early | exact | The picture should match the time shown |
| DIFF-6 | Signing in with an unknown name | answers about 100 times faster than for a real name | takes as long | The difference tells a stranger which names exist |
| DIFF-7 | A user who isn't an administrator lists users, or looks up another | sees everyone, who is an administrator, and when they last signed in | 403 | That is only an administrator's business |
| DIFF-8 | A user who isn't an administrator reads system info | sees the server's folder paths | paths are left out | Same |
| DIFF-9 | Searching for a symbol, such as `%` | lists everything | finds names with that symbol | A search shouldn't return what doesn't match |
| DIFF-10 | Stopping a video under 5 minutes part-way | marks it watched | watched only after 90%, as for longer ones | Ten seconds of a short isn't having seen it |
| DIFF-11 | Adding a library with a name already in use | silently adds "Movies2" | 400 | Nobody asked for a second library |
| DIFF-12 | Marking an item watched and favourite at the same moment | sometimes loses one or fails (2 of 20 tries) | both are always kept | Two apps, or two quick taps, do this |
| DIFF-13 | An item's ID | the same on every server with the same file path, so it can be worked out | can't be worked out from the path | Posters load without a sign-in, so a guessable ID would tell a stranger which films you have |
| DIFF-14 | A progress report from before the start, such as -5 s | keeps -5 s as the resume point | 400, nothing changes | No player can resume there |
| DIFF-15 | Stopping without saying where | marks it watched, and counts the play a second time | marks it watched | It was started once |
| DIFF-16 | An administrator asks for another user's watch state | sends it, and lets them change it | 403 | It belongs to that user (USER-4) |
| DIFF-17 | A user with no password | allowed, so their name is enough to sign in | 400 | Every library is private |
| DIFF-18 | A linked folder that leads nowhere, such as to a drive that isn't there | removes its films | keeps them | A drive that is unplugged for a day shouldn't empty the library. LIB-9 says the same of a whole library |
| DIFF-19 | A film's file is replaced by one with another name, in the same folder | a new item: no longer watched or a favourite | the same item, with its watch state, and listed while the new file is still being copied | A better copy is still the same film |
| DIFF-20 | An episode's file is replaced in the same way | sometimes loses its watch state (9 of 12 tries) | always the same item, with its watch state | Same |
| DIFF-21 | A list told both which kinds to include and which to leave out | ignores the ones to leave out | follows both | Leaving something out should leave it out |
| DIFF-22 | Names that start with an accented letter, such as `É` | finds nothing, though it sorts them with `E` | finds what is under `E` | The names are there, and a search finds them (BROWSE-11) |
| DIFF-23 | One film loose in a folder without a year, such as `B/Beta (1983).mp4` | calls it "B" | calls it "Beta" | "B" is a letter, not a film. With two films there, Jellyfin gets both names right |
| DIFF-24 | A linked folder that leads back to one it is in | the scan sticks on one film, even on a fresh scan after adding another | each film is found once, and the scan ends | One link shouldn't stop a library from working |
| DIFF-25 | An episode is watched while an app is open | its socket hears about the season but not the show | hears about both | The show's page and its count of what is left stay wrong until it is opened again |
| DIFF-26 | Films that came while the server was off | finds them at its next full scan, up to 12 hours later | finds them when it starts | People copy films in, then start the server |
| DIFF-27 | A library's folder, or one that it or a link in it leads to, that goes away and is made anew, as when a drive is mounted again | hears nothing from it any more | goes on noticing new films | Otherwise it needs a restart that nobody thinks of |
| DIFF-28 | How soon a change is noticed | after a minute without changes | after a second | A minute is long when you are waiting for a film |
| DIFF-29 | Someone tries one password after another | answers each at once, for ever | 429 with `Retry-After` after 5 wrong ones, and twice as long a wait after each | Passwords can be guessed. The owner still gets in: see "Guessing" |
| DIFF-30 | Looking through the server's folders before setup is finished | anyone can, without signing in | 401 | The first user is made before the first library, so nobody needs it, and a stranger learns what is on the disk |
| DIFF-31 | An ASS subtitle, for a device that only takes WebVTT or SRT | draws it into the picture, so the whole film is encoded again | sends its words in the form the device takes | The words arrive at once, and a small server can keep up |
| DIFF-32 | A subtitle file named for a language and a country, such as `Film.en-US.srt` | an unknown language called "en-US" | English, called "en-US" | Players pick subtitles by language |
| DIFF-170 | How many things a search found, in `/Search/Hints` with a `limit` | the limit | how many there are | An app can say that there is more |
| DIFF-720 | A device that nobody knows is given a name | keeps it | 404 | It would stay for ever |
| DIFF-721 | A script with an API key asks for a user's films, or what they watched | acts for that user, whoever it is | 403 | As for an administrator (DIFF-16). It can list all films without a user |
| DIFF-722 | A script with an API key asks for something that needs a user, and names none | 400, 500, or nothing at all happens | 400 | It isn't the server's fault, and somebody should notice |
| DIFF-723 | A device signs in twice with one confirmed code | signs it in | 404 the second time | It could undo the end of a sign-in (AUTH-721) |
| DIFF-724 | A code is confirmed a second time | 500 | 409 | It isn't the server's fault |
| DIFF-725 | A code was confirmed for someone who has been switched off since | signs them in | 403 | As with a password |
| DIFF-726 | An administrator confirms a code for somebody else | signs the device in as them | 403 | As for all that belongs to a user (DIFF-16) |
| DIFF-727 | An app is told to play something that its user may not see | tells it to play that | leaves it out | It couldn't play it, and its ID and tracks are nobody's business |
| DIFF-728 | An app is told to play something that isn't there, or an empty list | tells it to play nothing | 404 | Whoever pressed the button should hear that nothing will come |
| DIFF-729 | An app that hasn't opened its socket is told something | 204, and nobody hears it | 404 | The same |
| DIFF-730 | Someone whom the others needn't wait for (`SetIgnoreWait`) has to load | everyone stops, and only goes on when that device says so | the others go on | That is what they asked for |
| DIFF-731 | A group is asked to go to something that isn't in its list | no film is the current one any more, and nobody hears of it | nothing changes | The list may just have changed |
| DIFF-732 | A photo that says it has to be turned, as phones save them, in a smaller size | lies on its side | the whole photo, which says so still | It is seen the right way up |
| DIFF-740 | The network settings are saved: which addresses may connect, HTTPS, the port | saves them, and goes by them after a restart | 400, nothing is saved | None of them do anything here. Someone who shuts out strange addresses must not believe that they are |
| DIFF-741 | The settings are saved without `IsStartupWizardCompleted` | opens the setup again, to anyone who can reach the server | leaves the setup closed | An app that saves one setting must not let strangers in |
| DIFF-742 | A group of settings that doesn't exist is saved | 500 | 404 | It isn't there |
| DIFF-743 | Which languages the server itself can speak (`/Localization/Options`) | 105 | English | Its messages are only in English |
| DIFF-744 | The countries to choose from | 140, without Ghana and Cuba | every country in ISO 3166 | People live in the others too |
| DIFF-745 | A resume point is set to begin after 200% of a film | saves it | 400 | Nothing could be resumed any more |
| DIFF-746 | Stopping a task that isn't running | 500 | 204, nothing happens | It may just have finished |
| DIFF-747 | The tasks there are | twenty, most of them for what Peebee does by itself or doesn't have | the scan of the libraries | A button that does nothing helps nobody |
| DIFF-748 | Somebody who isn't an administrator restarts the server from the same computer | does it | 403 | Everybody's film would stop |
| DIFF-749 | A backup is made with posters and previews too | puts them in | holds only the database, and says so | Previews are made again, and posters are files beside it |
| DIFF-7400 | Apps send their logs, again and again | keeps all of them | keeps the last twenty | Anybody who is signed in could fill the disk |
| DIFF-750 | A playlist with films that someone may not see | shows them | leaves them out | A limit that a playlist gets around is none |
| DIFF-751 | Someone else's private playlist, in `/Items?ids=` | gives its name | leaves it out | It is private |
| DIFF-752 | A new collection with the name of one there is | empties that one and puts the new films in | is a second one | Nobody asked for the first to go |
| DIFF-753 | Moving something past the end of a playlist | 500 | puts it last | There is nothing else that it could mean |
| DIFF-754 | Sharing a playlist with nobody that is known, and a collection without a name | 500 | 404 and 400 | It's a wrong request, not a server fault |
| DIFF-755 | An owner asking what someone else may do with a playlist (`/Playlists/ID/Users/ID`) | says what the owner may do | says what the other may do | That is the question |
| DIFF-756 | Sharing a private playlist | 500 | shares it | That is what sharing is for |
| DIFF-757 | Someone who was taken off a playlist that they could edit | can still edit it | can't any more (403) | The owner took them off |
| DIFF-758 | A collection, by its ID, for someone who may not see collections | sends it, though no list has it | 404 | As for films (DIFF-800) |
| DIFF-5310 | Marking a playlist or a collection as watched | says that all of it is, and leaves the films in it as they were | marks the films too | That is what it says |
| DIFF-759 | Putting a playlist into another | sorts its films by name | keeps their order | Somebody chose it |
| DIFF-760 | A picture in a smaller size, when the app says nothing about `quality` | quality 100 | quality 90 | The file is less than half as large, and nobody sees the difference |
| DIFF-761 | A picture in a smaller size, for an app that says it takes WebP | WebP | JPEG, or PNG with transparent parts | Every app that takes WebP takes these too, so each size is made and kept once |
| DIFF-762 | A file that isn't a picture is uploaded as one | takes it, and shows it to every app | 400 | Nobody can see it, and the picture that was there is gone |
| DIFF-763 | A scan after someone uploaded a picture for a film with a `poster.jpg` | goes back to `poster.jpg` | keeps the one that was uploaded | Whoever uploaded it wants to see it |
| DIFF-764 | Deleting the picture of a film with a `poster.jpg` | deletes the file from the library | leaves the file, and shows none | Peebee never changes the films' folders. Without a copy, the file would be lost |
| DIFF-765 | Previews for seeking | only once a library's option is on and a task has gone through all its films | every film has them, and a sheet is made when someone first seeks there | Nobody has to know of them, and nothing is made that nobody looks at |
| DIFF-766 | Previews for seeking in an HDR film | grey and washed out, though its poster isn't | in the colours of an ordinary screen | Streams of the same film have them too (DIFF-779) |
| DIFF-767 | A film's backdrop is called `NAME-fanart.jpg` | is listed twice | once | It is one picture |
| DIFF-768 | A film's backdrops are called `backdrop-1.jpg` or `fanart1.jpg` | aren't found | are backdrops | Jellyfin wants `backdrop1.jpg` but `fanart-1.jpg`, and nobody can guess that |
| DIFF-769 | Pictures in a folder `extrafanart` | come in the order in which the disk has them | by name | The order stays when a library moves to another disk |
| DIFF-770 | `Smart` subtitles, with the sound in another language, and both a forced and a full subtitle in the viewer's | starts with the forced one, which only has signs and the like, if that is a file of its own or the default | starts with the full one | Someone who doesn't follow the sound needs all of the words |
| DIFF-771 | A subtitle file comes after someone chose tracks for a film | other tracks are chosen, because it remembers their numbers | the same tracks | They chose French, not number 2 |
| DIFF-772 | An administrator changes how another user's films start | can | 403 | It belongs to that user, as in DIFF-16 |
| DIFF-773 | Someone turns off remembering the sound they chose, but not the subtitle, or the other way round | forgets both at the next film | forgets the one | They are two settings |
| DIFF-774 | Seeking to where a picture subtitle already shows | leaves it out until the next one, unless a keyframe happens to lie before it | shows it | The words are on the screen at that moment of the film |
| DIFF-775 | Files that write one language in two ways, such as `fre` and `fra` | two languages called French to choose from, and each finds only its own | one, which finds them all | Nobody knows which of the two their films use |
| DIFF-776 | Stopping part-way in a version that isn't the film's first | the film has no resume point, only that version does | the film has it, and so does each version | It is one film, and people go on with it on another screen |
| DIFF-777 | A version named with only a space, a line or an underscore, such as `Film (2010) Extended.mkv`, in a folder with a year | every file in the folder becomes a film of its own | a version | The folder says that it is one film |
| DIFF-778 | A version called `4K` or `UHD` | comes after `1080p` | counts as `2160p` | It is the same thing |
| DIFF-779 | An HDR film for a device that needs a stream | sends its values as they are, so it looks grey and washed out. With the ffmpeg we test with, turning on tone mapping changed nothing | converts light and colours for an ordinary screen | Most 4K films are HDR, and most screens are not |
| DIFF-780 | Peebee applies a pipe-separated list of genre IDs. Jellyfin 12.4 documents this separator but can return all films in the library for it, including films with neither genre. |
| DIFF-790 | A static song stream is requested without a token | sends it | 401 | Song files require a sign-in just like films |
| DIFF-800 | A film that someone may not see, asked for by its ID: its file, `/Items?ids=`, or the number of things in `/Items` | sends the file, lists it, and counts what is hidden | 404, not listed, not counted | A limit that a link gets around is none |
| DIFF-801 | Someone who may not play anything (`EnableMediaPlayback`) | plays everything | nothing: `ErrorCode` is `NotAllowed`, and files and streams are 403 | The administrator said so |
| DIFF-803 | A list of what is in a library that someone may not see | 401 | 404 | Apps take 401 for a sign-in that has ended |
| DIFF-804 | Films, for someone who may only use the server from home and isn't there | sends the file and the stream | 403 | That is what the limit is for |
| DIFF-805 | The same behind a proxy that the server wasn't told about | takes everyone to be at home | sees that they aren't | Nobody notices a setting that is missing |
| DIFF-806 | Signing in again on a device that is signed in, at the most devices that someone may have | 403 | a new sign-in, and the old one ends | It isn't one more device |
| DIFF-807 | Wrong passwords, for a user with `LoginAttemptsBeforeLockout` | switches the user off after so many | goes on as in DIFF-29, and the policy says -1 | Otherwise any stranger could lock someone out |
| DIFF-1070 | A password that was set in a Jellyfin of long ago, and never changed | stays as it was kept then (PBKDF2 with SHA-1, 1,000 rounds), also after signing in | is kept as all others are from the first sign-in on | Whoever gets hold of the database guesses it several hundred times faster |
| DIFF-1130 | A list asked for films that aren't 4K, with `is4K=false` | gives nothing at all | gives those that aren't | "Not 4K" is most of a library, not none of it |
| DIFF-1131 | The first libraries, with `limit` | gives all of them | gives as many as were asked for | Every other list does |
| DIFF-1132 | "Continue watching" without `mediaTypes` | adds whole shows and seasons that were begun | only what can be resumed | A show has no place to go on from. "Next up" is for that |
| DIFF-1133 | Suggestions, for an app that names no kind | adds seasons, episodes and the libraries' own folders | films and shows | Nobody sits down to watch a folder |
| DIFF-1134 | A season or a show is marked as watched, and then one of its episodes becomes a favourite or is played | that episode counts as never watched again | it stays watched | Someone said that they have seen it |
| DIFF-1135 | "Next up" for a show of which someone began the second episode and finished none | the first episode | the one they began | That is where they are |
| DIFF-1160 | Episodes without a season, right in a show's folder | puts them in "Season Unknown" | puts them in season 1 (SHOW-6) | A show with one season is often kept like that |
| DIFF-1161 | A film with a picture size in its name, such as `Red Tide 1920x1080` | is from 1920 | has no year | It is the width of the picture |
| DIFF-1162 | Several videos in a film's folder that has a year, such as `Red Tide (2019)/making of.mkv` | each is a film of its own | only the film is listed | The folder says that it is one film, as in DIFF-777 |
| DIFF-1163 | `S01E07-S01E08`, and `S01E09-x264` | one episode, and the episodes 9 to 264 | the episodes 7 and 8, and one episode | That is what they mean |
| DIFF-1164 | A file that names another season than its folder, such as `Season 2/Show S01E05` | is listed in season 2, but says it is in season 1 | is in season 2 | Both can't be right, and people look for it where they put it |
| DIFF-1166 | A short series of which the files are called nothing but `Name.Part.1` and `Name.Part.2` | one episode in two parts | two episodes | They have an evening each |
| DIFF-5081 | A show with brackets in its name, and only a number after it in its files, such as `The [REC] Files 16` in `Season 1` | says neither season nor number | season 1, episode 16 | The brackets are part of the name |
| DIFF-1165 | A folder inside a film's folder that has a year, when the inner one names no year or the same film, such as `Red Tide (2019)/Bonus Disc` or `Red Tide (2019)/Red.Tide.2019.1080p` | is a film called "Bonus Disc", or the same film once more | isn't listed | It goes with the film. A sequel in there says its own year |
| DIFF-1167 | Two shows of the same name, `Remake (1980)` and `Remake (2010)` | one show, with the episodes of both | two shows | They are two shows |
| DIFF-1168 | A title in a season's folder that starts with a longer number or with the show's own name, such as `100% Name`, `2001 A Name`, or `12 Birds` in the show `12 Birds` | is episode 100, episode 1 of season 20, and episode 12 | has no number, and comes after the others | The number is part of the title |
| DIFF-5080 | Loose episodes of several shows have the same number, such as `A S01E01` and `B S01E01` | is one episode, and the others count as its versions | lists each | All but one could not be found |
| DIFF-1180 | A signed-in device sends one current password after another, to change it | answers each at once, for ever | 429 with `Retry-After` after 5 wrong ones, as for signing in | A borrowed device, or a stream's address that got out, has a sign-in but not the password. It mustn't lead to it |
| DIFF-1181 | An administrator repeats a setup call once setup is finished | answers it | 401 | Setup is over for everybody (SETUP-3). Users have calls of their own |
| DIFF-1182 | Before setup is finished, a web page from elsewhere names the first user, in the browser of someone who can reach the server | can, and is an administrator from then on | 403 | Any web site they have open could take over the new server. Our own page still can: it comes from the server's own name |
| DIFF-1183 | A file called `Film.mp4` that is really a list of other files | opens those, wherever they are, and offers to play them | nothing in it can be played | Whoever can put a file in a library, such as through a download, could otherwise see any film on the disk |
| DIFF-1184 | The database, when others may look into the folder it is in | everyone on the computer can read it | only the server's user can | It holds sign-ins that work, and the passwords' hashes. The folder may have been made by hand, or by the system |
| DIFF-1190 | Jumping to a moment of a recording in MPEG-TS that has to be encoded | shows the next keyframe, standing still, until the film gets there: seconds are never seen | shows that moment | The file has no index, so ffmpeg can only guess where a moment is |
| DIFF-1191 | A DVD's subtitle is drawn in, and the last one doesn't say when it ends | the last piece is 2 s longer than the playlist says | it ends with the film | Nothing is left to show, and the next episode should start |
| DIFF-1192 | A device that says it can't show a DVD's stretched dots | gets a stream with them | gets one in ordinary dots | It said so, and people would look too thin |
| DIFF-1220 | Setting a place in a film that is before its start or after its end, through `UserData` | keeps it | 400, nothing changes | No player can resume there, as in DIFF-14 |
| DIFF-1500 | An AV1 film whose level is the lowest there is, in the list that names a stream's tracks | names only the sound | names both | A player would take it for music |
| DIFF-1501 | A picture that has to be encoded, for a device that takes AV1, HEVC, VP9 and H.264 | encodes VP9 | encodes H.264 | It is made several times as fast, and every device takes it |
| DIFF-1540 | Port 8096 is taken, and nobody asked for a port | stops | takes the next free one, says so, and keeps it | People run both side by side |
| DIFF-1541 | Someone on the internet asks which servers there are (UDP 7359) | answers | says nothing | The answer is longer than the question, and the asker's address is easily forged, so a server could be made to flood somebody else |
| DIFF-1880 | A film whose file has a name that isn't UTF-8 | lists it if its folder's name is good, but can't play it, and says nothing | not listed, and the log says so (LIB-1880) | Its owner can see what is wrong and rename it |
| DIFF-1970 | Jumping in a film whose picture has to be encoded | waits until 3 s of it are encoded, because that is how long each piece is | pieces are 1 s long | The picture can come about twice as soon |
| DIFF-1971 | An app says that it takes a playlist compressed | gets it as it is | gets it compressed | Every line repeats the film's address, so with short pieces a two-hour film's is 2 MB, or 23 kB compressed |
| DIFF-1972 | A recording in MPEG-TS, whose picture the device can play | copied for everyone, and each piece begins at the next keyframe, later than the playlist says. Players that trust the playlist, such as Safari's, are up to that much off after a jump | copied only for a player that says it goes by the times in the pieces (`GoesByPieceTimes` in its DeviceProfile), and only if a look into the file finds true keyframes at most 12 s apart, soon enough. Otherwise it is encoded | Jumps are ten times as fast, and never to the wrong place |
| DIFF-2020 | A Matroska film that ffmpeg wrote, whose clock starts at 5 s, such as a recording that was cut | as long as its clock says at the end, so 5 s too long | as long as it plays | The bar goes on after the end, and there is nothing to show |
| DIFF-2021 | A film that ends before its header says so, such as a download that was cut off, and has to be encoded | the places after the end are answered with nothing, and a browser waits there for ever | each is one small piece, a single black picture, and the player finishes | Nobody knows why the picture stands still |
| DIFF-3490 | Where to begin reading a recording in MPEG-TS, which has no index, to show a moment of it | says nothing: a player reads here and there until it finds it | `GET /Peebee/Videos/ID/Key?at=` says it at once (PLAY-3490) | A jump needs one request in place of several |
| DIFF-3491 | Jumping away while a film is converted, and back to where that conversion broke off | the piece that was being written comes only when the new conversion has got that far, which can take minutes, and until then no other piece does either | every piece comes | The app shows "Loading" all that time |
| DIFF-7500 | The home screen after a library was renamed | shows it twice, with its old name too | shows it once | It is one library |
| DIFF-7501 | A film that is changed to have no name | has none | has the name of its files again | Nobody could find it |
| DIFF-7502 | `replaceAllMetadata=true`, for a film with another name and year | keeps the new name, and loses the year that the folder has | has the name and the year of its files again | That is what was asked for |
| DIFF-7503 | Deleting a film in whose folder another film has a folder, such as `Outer/Inner/` | deletes the other one too | deletes only what belongs to the one that was named | Nobody asked for the other film to go |
| DIFF-7504 | Deleting an episode called `S01E1`, beside `S01E10` | the other one's subtitle goes too, as does everything that begins alike | goes with its own only | They belong to another episode |
| DIFF-7505 | Deleting several at once, one of which isn't there, or is named twice | 404, and the others are gone | 404, and nothing is deleted. Twice is no mistake: 204 | What is refused mustn't have happened by half |
| DIFF-7506 | A film's file was changed, or its folder exchanged for another, and the server hasn't seen it yet | deletes what is there now | 409, and nothing is deleted | It isn't what the user saw |
| DIFF-7600 | Something that isn't a JPEG, PNG or WebP is uploaded as a user's picture | takes it, and sends it to every app | 400 | As for films (DIFF-762) |
| DIFF-7601 | A user's picture in a smaller size | the whole picture | that size | An app shows it small, next to a name |
| DIFF-7602 | Deleting a backdrop or a logo that is in the film's folder | deletes the file | leaves the file, and doesn't show it any more, until it is changed | As for posters (DIFF-764) |
| DIFF-7603 | The order of backdrops that were uploaded | is one in `/Items/ID/Images` and may be another in the item | is the same everywhere | An app that deletes the second one means the one it shows as the second |
| DIFF-7606 | Something that isn't a JPEG, PNG or WebP is uploaded for the sign-in page | takes it | 400 | As for films (DIFF-762) |
| DIFF-7607 | The sign-in page's picture is on, and nobody has uploaded one | shows posters from the library to anyone | 404 | Strangers need not see what films there are |
| DIFF-7604 | Two backdrops from the film's folder change places | swaps what is in the two files. After a scan the order may be another again | leaves the files, and remembers the order | Peebee never changes the films' folders (DIFF-764), and an order that someone chose has to last |
| DIFF-7605 | A backdrop is moved to the place where it is | 500 | 204 | There is nothing to do |

DIFF-12 and DIFF-20 are down to timing, so their tests only insist on Peebee's answer.

---

## Server

### Setup

| ID | Behaviour |
|---|---|
| SETUP-1 | A new server reports `StartupWizardCompleted: false`, with no sign-in needed. |
| SETUP-2 | Until setup finishes, anyone who can reach the server may name the first user and finish setup. That user is an administrator. |
| SETUP-3 | Once setup finishes, every setup call answers 401 and creates nothing. |
| SETUP-4 | Until setup finishes, `/Startup/User` says what the first user is called. Naming them again is refused with 403, so a stranger can't take the place of the owner. |

### Which port

| ID | Behaviour |
|---|---|
| PORT-1 | Without `--port`, the server uses 8096. If something is there already, on this computer or in a container that answers there, it takes the first free one from 8097 to 8105. It says in its log which port was taken, by Jellyfin if that is what answers, and the address to open. |
| PORT-2 | The port that it picked is kept with its data, 8096 too, and used from then on, in whatever order the servers are started. |
| PORT-3 | If its own port is taken, it takes another for this time and says that apps won't find it at its usual address. The next start tries its own again. |
| PORT-4 | `--port N` means N. If that is taken, the server stops and says by whom. It is not kept. |
| PORT-5 | If all of them are taken, the server stops and says so. |
| PORT-6 | Two servers never use the same data folder: the second one stops, whatever its port. |

### Being found

Apps look for servers by sending `who is JellyfinServer?` to everyone on the network, on UDP port 7359.

| ID | Behaviour |
|---|---|
| FOUND-1 | With `--public`, the server answers with its name, its ID and its address as the asker can reach it, with the port that it really has. Capitals don't matter, nor does what stands before or after the question. Anything else gets no answer. |
| FOUND-2 | Without `--public` it doesn't answer, because nobody else could open it. |
| FOUND-3 | Only one program on a computer can answer, and Jellyfin tries just once, when it starts. So a server on another port than 8096 waits a minute first, and Jellyfin gets there before it. |
| FOUND-4 | If another program answers already, the server says so in its log, with the port to type in apps, and works as ever. |

If Jellyfin is started more than a minute after such a server, apps don't find Jellyfin by themselves until both are restarted. Its address works as ever.

### Moving in from Jellyfin

Stop Jellyfin, and start Peebee in its place: `peebee --jellyfin /var/lib/jellyfin`. It works on a server that nobody has
set up yet, with the database of Jellyfin 12.4. `e2e/run.sh move` does it with the real one.

| ID | Behaviour |
|---|---|
| MOVE-1 | Film, show, music and mixed libraries come along, even when no kind was set. Users keep their settings and the server keeps its ID. Passwords still work, also those that Jellyfin has kept in its old way since long ago, and so do the sign-ins of apps, which take it for the same server. |
| MOVE-2 | So are what each user watched, how often and when, resume points and favourites. A file that isn't there gets its own back when it turns up, and until then it is in the log. What somebody did here since then wins. Nothing of this is lost if the server ends while it moves in or before its first scan does. |
| MOVE-3 | So are their limits: which libraries they see, ratings, tags, hours, devices, and whether they may play, download, delete or sign in at all, or tell other people's devices what to do. Films keep the ratings and tags that Jellyfin knew. The log says what stays behind. |
| MOVE-780 | Films, shows and episodes keep what Jellyfin had looked up or somebody had entered there: titles, sort titles, years, dates, descriptions, cast, genres, studios, ratings, and primary pictures from its standard metadata folder. A film in several versions has it for whichever is played. They follow moved paths and apply when media appears in a later scan. An NFO file beside the media takes precedence. Peebee keeps its own copy of the primary pictures. |
| MOVE-1070 | So are playlists and collections: their names, what is in them and in which order, who owns a playlist, and who else may see or change it. What isn't here comes back when it turns up. |
| MOVE-4 | Nothing in Jellyfin's folder is changed. If something is wrong, such as Jellyfin still running or a folder that isn't here, the server says what to do and doesn't start. `--folder OLD=NEW` is for a folder with another name here. |
| MOVE-5 | It goes to Jellyfin's usual port, 8096, even if this server had another while both were running. |
| MOVE-5310 | A signed-in app can open a film, episode or show from a card it kept from Jellyfin. Its old ID gives the details and ancestors of the same item by path, with Peebee's ID and the viewer's current limits. It gives no public picture. This survives a restart. |

### Updating

| ID | Behaviour |
|---|---|
| UPDATE-1090 | A new version starts with the data of any older one, and nothing that people did is lost: users, passwords, sign-ins, limits, settings, libraries, and what was watched. `e2e/layouts/` has one file for each way the database was ever laid out, and each is tried. |
| UPDATE-1091 | Before a version changes how the database is laid out, it makes a copy of it in `copies`, beside it, which only the server's user can read, and says so in the log. The last three of these are kept. Without a copy nothing is changed. A version that changes nothing makes none. |
| UPDATE-1092 | The version before starts with such a copy, put back in its place: see `docs/updating.md`. |
| UPDATE-1093 | A damaged database is never served. The server says that it is damaged, from when the newest copy is, and the command that puts it back, and stops. |
| UPDATE-1094 | If the database of a server that was set up is empty or gone, the server says so and stops. It doesn't start as a new one, whose first visitor would be its administrator. |
| UPDATE-1095 | `--restore FILE` puts a copy in the place of the database, on this computer or another, and moves the one that was there aside. A file that isn't a database is refused, and nothing changes. |
| UPDATE-1096 | While it runs, the server copies its database to `copies` once a day, without stopping, and keeps the last seven. After a start the first is due when the newest is a day old, and on a new server an hour after setup. If nothing has changed there is no new one. |
| UPDATE-1097 | Each such copy is read through before an older one goes. If the database is damaged on the disk, the good copies stay and the log says so, while the server goes on. |

### Who can see what

Every library is private. Browsing, playing, downloading and subtitles all need a sign-in on this
server. The only exception is posters (IMG-1): apps load them as plain images, with no way to send a
sign-in, so they are protected by an ID nobody can guess (DIFF-13). There is no online account, and no
way to make a library public.

**Looking films up online works as in Jellyfin, but with a warning first.** Before the first lookup, the
administrator is told in plain words what is sent (titles, years and IDs, from this server's address), to
which company, and can say no. That is asked when a library is added, with looking up already chosen, and
each library can turn it off later. A library added through the API follows Jellyfin's own options. File
names, users and what anyone watches are never sent.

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
| SYS-8 | A body may come with its length or in chunks, and a request may arrive in any number of pieces. The answer is the same. |
| SYS-1220 | A long answer in JSON is compressed for an app that says it takes gzip, and for no other. |
| SYS-740 | An administrator can change the server's settings (`/System/Configuration`, and groups such as `/System/Configuration/encoding`), and they survive a restart. What is left out goes back to the usual, what nobody knows is dropped, and something of the wrong kind is 400. Everyone who is signed in can read them, as apps do. |
| SYS-741 | `ServerName` is what the server calls itself. Apps that look for servers on the network hear the new name after the next start. |
| SYS-742 | `MinResumePct`, `MaxResumePct` and `MinResumeDurationSeconds` say where in a film a resume point is kept and from where on it is watched. |
| SYS-743 | What the sign-in page should say and how it should look (`LoginDisclaimer`, `CustomCss`) can be set, and is there before anyone signs in. |
| SYS-744 | The languages and countries to choose from come with their ISO codes. |
| SYS-745 | Without plugins their list is empty, and so are the lists of packages and repositories. |
| SYS-746 | An administrator sees the scan of all libraries as a task (`/ScheduledTasks`): whether it runs, when it last began and ended, and how that went, also after a restart. They can start it and stop it. What a stopped scan found is left for the next one. |
| SYS-747 | When it runs by itself can be changed: every so often, at a time of day or of the week, or not at all. Usually that is every 12 hours. It also runs at each start, and changes are noticed in between. `MaxRuntimeTicks` is kept, but does nothing yet. |
| SYS-748 | The open apps of administrators hear when the scan starts and when it ends (`ScheduledTasksInfo`). |
| SYS-749 | An administrator sees how full the drives are that hold the server's data and each library's folders (`/System/Info/Storage`). A drive that hangs keeps nobody else waiting. |
| SYS-7400 | An administrator can see what happened (`/System/ActivityLog/Entries`): who signed in or out, from which address and on which device, which sign-ins failed, who watched or downloaded what, and which users came, went or got another password. The newest comes first, and it can be searched, sorted and read in parts. It goes after 30 days, or as many as `ActivityLogRetentionDays` says. |
| SYS-7401 | A failed sign-in is only written down if there is such a user, because people type their password in the wrong box. No password and no token is ever in there, nor in the log. |
| SYS-7402 | The log goes to whoever started the server, as before, and to a file for each day in `log`, in the data folder. Only the server's user may read them. An administrator can list and read those of the last three days (`/System/Logs`). |
| SYS-7403 | An administrator can make a backup of the database (`/Backup/Create`), and see which there are (`/Backup`), also those that the server makes by itself. One that was made by hand stays until somebody deletes it. |
| SYS-7404 | An administrator can go back to one of them (`/Backup/Restore`). It is read through first, and a damaged one is refused while everything goes on. Then the server begins anew with it, within seconds, and what was there is only moved aside. |
| SYS-7405 | An administrator can restart the server and shut it down (`/System/Restart`, `/System/Shutdown`). Open apps are told first, and everything is saved. |
| SYS-7406 | Whoever is signed in can send the log of their app (`/ClientLog/Document`), up to 1 MB, unless an administrator has switched that off. Administrators find it beside the server's own. |
| SYS-7407 | Programs that bring films, such as Radarr and Sonarr, can say where something came, changed or went (`/Library/Media/Updated`), with a user's token or an API key. Then the server looks there, also in a library that it doesn't watch (LIB-14). A place outside the libraries is passed over, and a body that says no place is 400. |
| SYS-2900 | `peebee --report` prints what helps to find a fault, to send along with it: version and build, system, ffmpeg, the kind of each drive and the room left, how many films, users and devices there are, how long the server has run and how much memory it took, and what the log complained about in the last three days. It works while the server runs and when it doesn't start. No name of a film, file, folder, person or device is in it, no address and no token, and it isn't sent anywhere. |
| SYS-2901 | When something keeps everybody waiting for longer than 100 ms, the log says for how long and which call it was, at most once in ten seconds, and the report lists the last of those. |
| SYS-5300 | Whoever is signed in can send feedback from their app (`POST /Peebee/Report`): the server sends it to GitHub, as a ticket titled "Feedback" if the first line is empty. What goes out is what they wrote, the version of the server and the app, and the report's own number. `POST /Peebee/Report/Preview` shows exactly that, and sends nothing. |
| SYS-5301 | Only if they tick it, technical details go too: what `peebee --report` prints (SYS-2900), what the app says of itself (system, screen, driver, page, player), and what kind of film it is about, by its codecs and size. They are gathered in that moment and not before. No name of a film, file, folder, person or device is in them, no address and no token. |
| SYS-5302 | An administrator gives the server a GitHub token once, for everybody at home (`POST /Peebee/Report/Settings`), or takes it away. Only the server's user can read it on the disk. Nobody is told what it is, and it isn't in the database's copies, the log, a report, or the list of programs. It goes to GitHub and nowhere else, also when GitHub's answer leads elsewhere. |
| SYS-5303 | Without a token the answer has the address of a ticket that is filled in, and so it has if GitHub doesn't take the token. If GitHub can't be reached, the app sends the report again later. It becomes one ticket, also if it had got there and only the answer was lost. |
| SYS-5304 | Everybody can send five reports in an hour. An administrator can switch it off for all. |

One chooses the graphics chip (HLS-1341). The other settings are kept and shown again, but do nothing yet.

### What existing apps ask for

Found by running real apps against Peebee: `e2e/apps/`.

| ID | Behaviour |
|---|---|
| APPS-1 | Before anyone signs in, an app may ask whether Quick Connect is on and how the sign-in page should look. Neither says anything about the server's users or films. |
| APPS-2 | Each app can keep its settings (`/DisplayPreferences`). They are separate for each user and each app, and survive a restart. Before that, usual values are sent. |
| APPS-3 | The addresses of older apps, such as `/Users/ID/Items`, give the same answers as today's `/Items`. |
| APPS-4 | A speed test sends as many bytes as were asked for, up to 10 MB, and needs a sign-in. Jellyfin rounds the number up. |
| APPS-5 | Requests for things the library lacks return an empty list. This includes extras, trailers, theme songs and live TV. |
| APPS-1130 | A player that is paused may say that it is still there (`/Sessions/Playing/Ping`). |
| APPS-6 | An app that says what it can do, or asks whether it is at home, gets an answer. |
| APPS-7 | An app can ask how many films, shows and episodes there are, which years a library's films are from and which genres they have (`/Items/Filters`, `/Items/Filters2`), and which season, show and library an item is in. |
| APPS-8 | Every field that Jellyfin's API description says is always there is there, because apps with strict types stop without it. `e2e/apps/types.mjs` checks them all. |
| APPS-170 | A date in a request may leave out the time, the seconds or the zone: `2025-12-25`, `2025-12-25T10:00`. Without a zone it is UTC. Anything that isn't a date is 400. |
| APPS-171 | An app may leave out the quotes in its `Authorization` header, and may write a field's name in a request with a small first letter: `userName` for `UserName`. Kodi's does both. |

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
| AUTH-9 | While someone sends many wrong passwords, the right one still works from another address, and nobody who is signed in notices. |
| AUTH-10 | Behind a proxy on the same computer, the address is the last one in `X-Forwarded-For`, in the last such line if there are several. From anyone else that header means nothing. |
| AUTH-11 | `e2e/access.mjs` says of every call who may make it: anyone, a user, or only an administrator. Everyone else gets 401 without a sign-in, or with one that has ended or never was, and 403 with one. A call that isn't in that table fails the checks. |
| AUTH-12 | No password or sign-in is ever in the server's log, or in the arguments of the programs it starts, which everyone on the computer can read. |
| AUTH-720 | An administrator sees every device that is signed in (`/Devices`): its app, who uses it, and when it was last here, also after a restart. The last one comes first. They can give it a name of their own. |
| AUTH-721 | An administrator can end a device's sign-in. The next request from there is 401, and its open socket closes. If several people are signed in on it, all are signed out. |
| AUTH-722 | `/Sessions` says who has been here since the server started, from which address, and what plays there: how far it is, whether it is paused, and on which tracks. While it plays, its place goes on between two reports. Someone who isn't an administrator only sees their own devices. A player that says nothing for five minutes is taken for gone. |
| AUTH-723 | What an app says that it can do (`/Sessions/Capabilities`) is in `/Sessions` too. |
| AUTH-724 | An administrator can make API keys for scripts (`/Auth/Keys`), see them, and take them away again. They stay after a restart. A key is sent like a sign-in, in `Authorization` or as `ApiKey`, and may do what an administrator may: look after users, libraries, settings and tasks, and list and fetch films. |
| AUTH-725 | A key that was taken away is 401 at once. It isn't a user or a device, so it is in no list of those. |
| AUTH-726 | Quick Connect signs a device in without typing a password there. The device shows a code of six digits. Somebody who is signed in elsewhere confirms it (`/QuickConnect/Authorize`), and the device is signed in as them. |
| AUTH-727 | Until its code is confirmed, the device can't sign in. A wrong or used code, or one that is ten minutes old, does nothing. |
| AUTH-728 | An administrator can switch Quick Connect off. Then no code is given out, confirmed or used. |
| AUTH-729 | An app can be told what to do by another, for example a television by a telephone. It has to say that it wants that (`SupportsMediaControl`), and to have its socket open. `/Sessions` says which ones can, and `controllableByUserId` lists only those that somebody may tell. |
| AUTH-7200 | It is told what to play (`/Sessions/ID/Playing`): films, a season, a show or a library, now, next or last, from which place and with which tracks. `PlayShuffle` mixes them first. A single episode brings those after it, unless its user has switched off that the next one plays by itself. |
| AUTH-7201 | It is told to pause, go on, stop or jump (`/Sessions/ID/Playing/Pause`), to change the loudness, go home and so on (`/Sessions/ID/Command`), to show a message (`/Sessions/ID/Message`) or the page of a film (`/Sessions/ID/Viewing`). If it has several windows open, only one of them hears it. |
| AUTH-7202 | Everybody may tell their own devices. An administrator may tell all, and so may those with the right to it (`EnableRemoteControlOfOtherUsers`). For others it is 403. |

**Guessing.** Wrong passwords are counted for each address with each name (5 are free), for each address
(20) and for each name (50). After that every wrong one doubles the wait, from 1 s to 5 minutes, or to 10 s
for a name. The server forgets them after 15 minutes. A device that is signed in, or an address that a
name has signed in from, isn't held up by what others do. The current password, asked for when
changing it, is counted for each sign-in in the same way (DIFF-1180). **What this can't prevent:** while many addresses
at once guess at one name, a new device in a new place may have to try a few times.

A proxy on another computer has to be named with `--proxy ADDRESS`. Without that, everyone behind it
shares one address.

### Users

| ID | Behaviour |
|---|---|
| USER-1 | An administrator can add a user. The new user is not an administrator. |
| USER-2 | An empty name, or one already taken in any case, is 400. |
| USER-3 | Only administrators may add or delete users, change libraries or start a scan. Others get 403. |
| USER-4 | Watch state and favourites belong to one user. Reading or changing another user's is 403. |
| USER-5 | Changing your password needs the current one (403 if wrong). The old password then stops working, and your other devices are signed out. |
| USER-6 | Deleting a user ends their sign-ins. |
| USER-7 | `/Users/Public`, which apps ask for before anyone signs in, answers with an empty list. It never names anyone. |
| USER-8 | An administrator can set another user's password without knowing the old one. That user is then signed out everywhere. |
| USER-760 | Users can give themselves a picture and take it away again, and an administrator can do so for everyone. For anyone else it is 403. It needs no sign-in to be shown, like all pictures, its tag is in what the server says of the user, and it can be had in a size. Without one it is 404. It goes when the user does. |

### Limits

An administrator sets them for each user with `/Users/ID/Policy`, as in Jellyfin. They count for administrators too.

| ID | Behaviour |
|---|---|
| LIMIT-1 | Someone who sees only some libraries finds nothing of the others: not in lists, searches, counts, filters, "latest", "next up" or "continue watching", and not by its ID. Asking for it, its picture, its file, its subtitles or its stream is 404, as if it weren't there, and so is marking it. |
| LIMIT-2 | Someone who is switched off can't sign in (403), and all their sign-ins end. They stay ended when the user is switched on again. `isDisabled` lists only those who are, or only the others. |
| LIMIT-3 | Someone with hours can use the server only then, by the server's own clock. Otherwise every call is 403, and so is signing in. |
| LIMIT-4 | Only an administrator can change limits (403). A policy without all that belongs in it is 400 and changes nothing. The last administrator who can sign in can't be switched off or made an ordinary user (403). |
| LIMIT-5 | Someone who may not download gets 403 for `/Items/ID/Download`, and items say so in `CanDownload`. They can still play. |
| LIMIT-6 | Someone with an age limit sees nothing with a higher rating. Something without a rating is shown, unless its kind is blocked (`BlockUnratedItems`). With tags they see nothing that has a blocked one, or that has none of the allowed ones. An episode goes by its show, unless it has a rating of its own. |
| LIMIT-7 | Open apps hear only of new films that their user may see. |
| LIMIT-8 | Someone who may only use the server from home gets 403 for every call from anywhere else, and for signing in. Home is this computer and the private addresses of a home network. Behind a proxy, every address in `X-Forwarded-For` has to be one of those. |
| LIMIT-9 | Someone who may only be signed in on so many devices at once gets 403 on one more, until they sign out on another. |
| LIMIT-10 | Someone who may only use certain devices gets 403 when signing in on another, and sign-ins on others end. |

### Libraries

| ID | Behaviour |
|---|---|
| LIB-1 | An administrator can add a library with a name, a kind (`movies`, `tvshows` or `mixed`) and folders. |
| LIB-1120 | A mixed library shows films and series together. Leaving out the kind also makes a mixed library. A folder with seasons holds a series. A year in parentheses at the end of its name is left out of both the title and the production year. A loose video is a film even with an episode number in its name. The home view leaves out `CollectionType`. |
| LIB-2 | A folder that doesn't exist is 400, and the library is not added. |
| LIB-3 | Starting a scan answers at once, and the scan runs in the background. |
| LIB-4 | A scan adds new files and removes deleted ones. |
| LIB-5 | A rescan keeps the ID and watch state of files that haven't changed. |
| LIB-6 | A file that isn't really a video doesn't stop the scan. It is listed without a running time, so its owner can see that something is wrong. |
| LIB-7 | Without a title or year in an NFO file, a film's name is its folder's name, and its year comes from the `(2019)` at the end. A show's name leaves the year out. |
| LIB-28 | A year is also found elsewhere in a name, as in `Red.Tide.2019.1080p.WEB`, `Red Tide [2019]` or `Red Tide (2019) [1080p]`. The last one counts, and a name that starts with a number, such as `1917`, has none. |
| LIB-29 | Films without years that lie together in a folder without a year are listed one by one, like those in LIB-11. |
| LIB-8 | Removing a library removes its items. The files on disk are never touched. |
| LIB-750 | An administrator can rename a library. Everything in it stays, with what was watched and who may see it. A name that is taken is 409, none is 400, and a library that isn't there is 404. |
| LIB-751 | An administrator can give a library another folder, or take one away. With the next scan its films come, or go. The files are never touched. A folder that isn't there is 404. |
| LIB-752 | An administrator can change what LIB-14 says of a library later, too. Others get 403 for all of these. |
| LIB-753 | An administrator can change what is known about a film, a show, a season or an episode, and the name of a playlist or a collection (`POST /Items/ID`): its name, year, number, plot, rating, tags, genres, studios and people, and what it sorts by. Apps send the whole item back. What is missing is then empty, but lists that are missing stay. It outlasts scans and restarts, search finds the new name, and the films' folders are never touched. Others get 403. |
| LIB-754 | A changed rating or tag counts for everyone's limits at once (LIMIT-6). A show's goes for its episodes. |
| LIB-755 | `POST /Items/ID/Refresh` looks at an item's files again, and with `replaceAllMetadata=true` what was changed is forgotten. |
| LIB-756 | `/Localization/ParentalRatings` has every rating that Jellyfin knows in the United States, with its age, and `/Items/ID/MetadataEditor` has all that an app needs to change an item. |
| LIB-757 | `DELETE /Items/ID` deletes a film, an episode, a season or a show for good, and `DELETE /Items?ids=` several: 204, and they are gone from the lists at once. A film that has a folder of its own goes with the whole folder, also when only one of its versions is named, and so do a season and a show. A film that shares its folder, and an episode, go with what is named like them: subtitles, pictures, `.nfo`. A link is deleted, and not what it leads to. What isn't there is 404. To name one twice, or a show together with its episode, is no mistake. A library, a season without a folder of its own, and music are 401. |
| LIB-758 | Only those may delete who have the right to, everywhere (`EnableContentDeletion`) or in some libraries (`EnableContentDeletionFromFolders`). The first administrator has it, others only when it is given to them, administrators too. Everybody else gets 401. `CanDelete` says it of each item. |
| LIB-9 | If a library's folder is missing or empty, as when its drive isn't mounted, a scan keeps what was found there before. |
| LIB-10 | A film is found however many folders it is in, such as a box set's or a letter's. |
| LIB-30 | So is one in a folder inside another film's folder, such as a sequel, and one that lies loose beside folders of films. A film without a folder of its own is called by its file's name, up to the year. |
| LIB-5080 | A video that lies loose in a folder of shows is an episode without a show, called by its file's name, even if that has no number. It is in its library, among the episodes and in searches, but not in what is new or what comes next, which go by show. |
| LIB-1241 | Films are found by the endings that Jellyfin takes, in large and small letters: also what camcorders (`.mts`, `.m2t`, and `.dv` from tapes), telephones (`.3gp`), recorders (`.wtv`, `.dvr-ms`) and older programs (`.vob`, `.divx`, `.ogm`, `.rmvb`) make. Jellyfin also lists disc images and a few kinds that this server can't play yet (`.m2v`, `.amv`, `.nsv`, `.nuv`, `.pva`). Those stay out, because a film that never plays helps nobody. |
| LIB-31 | A disc that was copied whole is a film, called by its folder: a DVD (`VIDEO_TS`, or its files right in the film's folder) or a Blu-ray (`BDMV`). The film on it is the largest title of a DVD, whose files play as one, or the largest stream of a Blu-ray. A DVD is always converted, and can't be downloaded. One whose path has a `|` isn't listed. |
| LIB-11 | Films that lie together in one folder, each with its own title and year, are listed one by one. Versions and parts of one film are listed once, and extras not at all. |
| LIB-12 | A new film is listed soon after its last byte is written, without anyone asking for a scan. While it is still being copied it is not listed. |
| LIB-13 | The same goes for files and folders that are renamed, replaced or removed, and for pictures. What is listed and hasn't changed stays listed all the while. |
| LIB-14 | A library added with `EnableRealtimeMonitor: false` only changes when a scan is asked for. |
| LIB-15 | A rescan only reads files whose size or date has changed, so a large library stays quick. |
| LIB-16 | A trailer or a sample beside a film or an episode is never taken for it, nor listed. |
| LIB-17 | An administrator can look through the server's folders to choose one: its drives, what a folder holds (folders, files or both, in name order), the folder above, and whether a path is there. A folder that isn't there is 404, and no path is 400. Others get 403. |
| LIB-18 | A film's running time is how long it plays. What was cut from it without encoding it again doesn't count, though it is still in the file, and neither does a last subtitle that ends after the film. |
| LIB-19 | A file or folder may have any name. One that looks like a command, SQL, HTML, an option or an address is listed as it is written, plays, and does nothing else. |
| LIB-1880 | What has a name that isn't UTF-8, as on some old disks, can't be listed. The log says how many there are and names one. |
| LIB-1881 | A folder that the server may not read is left out. The log says how many there are and names one. |
| LIB-780 | A film takes its title, year and plot from `movie.nfo` in its own folder, or else from a file named like the film with `.nfo` instead of its ending. Each missing field keeps its usual value. |
| LIB-781 | Without a plot in the NFO file, an MP4 or MKV supplies its synopsis, description or comment, in that order. The film wins a tie with its video track. Audio tags do not count. The film's page gives the plot as `Overview`, and lists give it when asked for that field. `hasOverview` selects films with or without a plot. |
| LIB-782 | A movie's NFO supplies its genres, studios, actors and their roles, directors and writers. Genres separated by slashes are listed separately. Repeated genres and studios keep the first spelling. Actors with an order number come first in numerical order. Other actors keep their file order. The movie page includes them. Movie lists include `Genres` and `GenreItems` when asked for `Genres`, `Studios` when asked for it, and `People` when asked for it. The same genre, studio or person has the same ID on different movies. |
| LIB-783 | `GET /Persons`, `GET /Genres` and `GET /Studios` list the people, genres and studios of visible items. A list can be narrowed to a library or by name and paged. On `/Persons`, `appearsInItemId` restricts the list to one title. `personTypes` and `excludePersonTypes` apply to each credit on the visible titles, with the spelling shown in `Type`. A named entry opens by name or through `GET /Items/ID`, with its film count. Movie lists use `person`, `personIds`, `genres`, `genreIds`, `studios` and `studioIds` to find films with those credits. `personTypes` limits the kind of credit. Person names in the `person` filter match their spelling. Genre and studio IDs can be separated by commas or pipes. |
| DIFF-7700 | An episode in two files, `part1` and `part2` | shows the first, and the second can't be found | shows both | Otherwise nobody learns how it ends |
| DIFF-5160 | Deleting only a later part of a film, such as `cd2` | deletes the file | 401 | What is left would be half a film |
| DIFF-5170 | A DVD with a short film and something else on it, such as a trailer | plays the first file of each title, one after the other | the largest title, to its end | The film is what one wants to see |
| DIFF-1290 | Plugins | .NET programs, which may do anything on the machine | small programs in Lua, which may do only what they say and an administrator agreed to | .NET programs can't run here. A plugin comes from a stranger |
| DIFF-6460 | A film from a tape camcorder (`.dv`), but for those with 720 lines | `IsInterlaced` is false | true | Such films are, and otherwise moving things have ragged edges |

### Browsing

| ID | Behaviour |
|---|---|
| BROWSE-1 | Each library is a view with a name and, unless mixed, a kind. |
| BROWSE-2 | A library's direct children are films or shows, not episodes. |
| BROWSE-3 | Sorting by name ignores a leading "A", "An" or "The", and works in both directions. |
| BROWSE-4 | Sorting by year works. |
| BROWSE-5 | `startIndex` and `limit` return a window, with the full total. A window past the end is empty, not an error. |
| BROWSE-6 | Search finds part of a name in any case, in lists and in the short answers for someone who is typing (`/Search/Hints`). |
| BROWSE-7 | Text in a search is never treated as a database query. |
| BROWSE-8 | One item gives its file, container, running time, and each video, audio and subtitle track. |
| BROWSE-9 | An unknown item is 404. |
| BROWSE-11 | Search ignores accents, and finds `ß` by `ss`. Names in any script are found. |
| BROWSE-12 | Names sort the way people read them: "Film 2" before "Film 10", and "É" with "E". |
| BROWSE-10 | "Latest" lists films and shows, the newest first, and respects `limit`. |
| BROWSE-24 | "Recently added" leaves out what this user has watched, unless their settings say otherwise or `isPlayed` asks for it. A show with one new episode shows that episode, and one with more shows itself. `groupItems=false` gives every episode. A show says how many new episodes it has (`ChildCount`). |
| BROWSE-13 | Without a sort, a search gives names that start with the text first. |
| BROWSE-14 | Items asked for by ID come back in the order asked. An app may repeat a parameter or put commas between its values. |
| BROWSE-15 | With no parent, a list that isn't recursive gives the libraries. |
| BROWSE-16 | A list leaves out an item's file and tracks unless `fields` asks for them. Whatever `fields` says, it changes no other answer. |
| BROWSE-17 | A list can be narrowed by year, by first letter, by kind of media, and by kinds and items to leave out. |
| BROWSE-18 | A list can be sorted by how often and how recently something was played, and by whether it was watched. |
| BROWSE-19 | A parameter with nothing after it, such as `limit=`, or nothing but spaces, counts as not given. |
| BROWSE-20 | A list asked for something that nothing here has, such as a genre, an actor or a rating, is empty. It never ignores the question. |
| BROWSE-5310 | Lists can be narrowed by what was said about a film or a show: `tags`, `officialRatings`, `hasOfficialRating`, `minCommunityRating`, `minPremiereDate`, `maxPremiereDate` and `seriesStatus`. Of several tags or ratings, with `\|` between them, any will do. `/Items/Filters` says which tags and ratings there are, only of what this user may see. |
| BROWSE-21 | A list can be narrowed by a picture's size, by subtitles, sound language and poster, by episode and season number, and to an item with its neighbours. A show or a season has the size, the subtitles and the languages that any of its episodes has. |
| BROWSE-22 | What a list answers as `StartIndex` is what was asked, also past its end. |
| BROWSE-23 | Counts can be limited to favourites. |
| BROWSE-1130 | Suggestions are films and shows in no order, or the kinds that `type` and `mediaType` ask for. |
| BROWSE-1131 | With `enableUserData=false`, a list leaves out what the user has done with its items. |
| BROWSE-1132 | `seasonId` counts more than `season`, for an app that sends both. Seasons can be only the specials, or all but those. |
| BROWSE-1133 | `filters` can ask for files only (`IsNotFolder`) or for shows and seasons only (`IsFolder`), and "Continue watching" can be searched. |

### Playlists and collections

| ID | Behaviour |
|---|---|
| LIST-1 | Anyone can make a playlist, by JSON or by the address. A show, a season or a library stands for all that can be played in it. It keeps its order, and may hold a film twice. Another playlist that is put in, or itself, gives each of its films once. At most 100,000 fit, and more is 400. An ID that isn't there is 400 for a new one, and left out when it is added later. |
| LIST-2 | More can be put into a playlist at the end or at a position, moved, and taken out. Taking out a film takes it out everywhere. |
| LIST-3 | Everyone sees a playlist, unless it is private: then it is 404 for all but its owner and those it is shared with, administrators too. Only the owner, and those who may edit it, can change it (403). Only the owner can share it. |
| LIST-4 | A change names what is new, such as the name or the films, and leaves the rest. |
| LIST-5 | A playlist is deleted by its owner or an administrator, and a collection by an administrator. For others that is 401. The films stay. |
| LIST-6 | Playlists and collections are on the home screen as soon as there is one to see, and lists of these kinds (`Playlist`, `BoxSet`) have them. A film names the collections that it is in (`/Items/ID/Collections`). |
| LIST-7 | Administrators can make collections of films and shows, and change them. Others get 403. One is shown by year, those of one year in the order in which they were put in, or in the order that was asked for. With an ID that isn't there it is 400. |
| LIST-5310 | A playlist and a collection can be a favourite, and be marked as watched or not: that marks all that is in it. They say how much in them is not watched yet, and lists of them can be narrowed by both. |

### Shows

| ID | Behaviour |
|---|---|
| SHOW-1 | Seasons and episodes come back in order, numbered from the file names (`S01E02`). |
| SHOW-2 | Episodes can be limited to one season. |
| SHOW-3 | A show and a season count their unwatched episodes, and are watched when that reaches 0. |
| SHOW-4 | "Next up" gives the episode after the last one watched, across seasons. |
| SHOW-5 | "Next up" leaves out shows nobody has started and shows that are finished. Asked about one show that nobody has started, it gives the first episode. |
| SHOW-1130 | A show is started once one of its episodes is, however short a while. "Next up" then gives that episode. |
| SHOW-14 | A show of every day may name its files by the day, such as `Name.2024.03.05`, `Name - 2024-03-05` or `Name.05.03.2024`. They have that year and no number. A folder called by a year, right in a show's own, is that season. |
| SHOW-15 | A show whose files name neither a season, a number nor a day has all of them as episodes. |
| SHOW-16 | A show's name leaves out the season and what follows it, and has spaces for dots, as in `Fin.Tales.S01.1080p.WEB`. |
| SHOW-17 | A show may have a folder for each season beside each other in the library, such as `Name.S01.1080p` and `Name.S02.1080p`, also beside a folder of its own, `Name`. It is one show, and what was watched stays when one of the folders goes or comes, as does its place in playlists. If there are both `Name` and `Name (2010)`, the seasons belong to `Name`. Such a show can't be deleted at once. |
| SHOW-18 | A show with a folder in several of its library's, such as on two drives, is one show. The folders have the same name, and one may leave out the year. While a drive is away the show stays as it is, and so does what was watched. Such a show can't be deleted at once. |
| SHOW-10 | "Next up" has an episode that was stopped halfway, also when it is the first of its show. `enableResumable=false` leaves those out, and `nextUpDateCutoff` shows not watched since then. |
| SHOW-6 | Episode files named in other common ways are numbered too: `1x02`, `S01.E02`, `Episode 2`, `Ep 2`, `E02`, `02 - Name`, `Name - 02`, `1of3`, `Part 2`, and the show's name with a number. In a season's folder, one or two digits in front are enough, as in `02 Name`, unless the show's name starts with them (DIFF-1168). In a show's own folder without a season, they are in season 1. |
| SHOW-7 | A video in a season folder that has no number we can tell is still listed, after the others. |
| SHOW-8 | Episodes can start from a given one, or be only a given one and those beside it. None are ever missing, so asking for missing ones gives none. |
| SHOW-9 | A season's folder may also be called `Season1`, `Season 2 (2011)`, `Season 03 - Name`, `Series 4`, `5`, `6th Season`, `Show.S07.1080p.WEB`, or the word for it in another language, such as `Staffel 8` or `Säsong 9`. |
| SHOW-11 | Episodes are found in folders of their own, inside a season's or right in the show's. A video that is alone in such a folder may leave its number to the folder's name. In a folder that names no season, only files that name season and episode count. |
| SHOW-12 | Episodes named as anime usually is, `[Group] Name - 05 [1080p]`, are numbered, also as `05v2` and with `_` for spaces. |
| SHOW-13 | A file that holds several episodes, such as `S01E01-E02`, `S01E03E04` or `1x05-06`, says which is the last in `IndexNumberEnd`. |

### Music

The test library in `music/` has four tracks on three albums by two album artists.
One track has a guest artist. The filenames leave out the titles so that a test can
tell whether the scanner read the tags. Each track plays a different steady tone.

| ID | Behaviour |
|---|---|
| MUSIC-1 | In a music library, artist and album folders become MusicArtist and MusicAlbum items. MP3 and FLAC songs become Audio items under their album. The tags give each song its title, number, year, genre, artist and album artist. A guest appears among the album's artists too. The album's running time adds up the songs. |
| MUSIC-2 | PlaybackInfo describes the original MP3 or FLAC and reports direct play for a matching audio profile. A player can read the file or a byte range at the static audio address or at the universal audio address when it asks for the original format. |
| MUSIC-3 | Albums and songs link to the artists in their music library by name and ID. ArtistItems includes the performers, including guests. AlbumArtists names the album artist even on a guest's song. |
| MUSIC-4 | `GET /Audio/ID/Lyrics` returns a song's local lyrics. A same-name `.lrc` file gives lines sorted by time, with start times in ticks. A same-name `.txt` file gives plain lines without start times. When both exist, timed lyrics come first. A song with no lyrics gives 404. |

### Images

| ID | Behaviour |
|---|---|
| IMG-1 | `poster.jpg` beside a film is its primary image. It needs no sign-in, because apps load it with plain image tags. |
| IMG-3 | A show's folder may have a picture too. It may also be called `folder.jpg` or `cover.jpg`, or be a PNG. |
| IMG-4 | A picture that has changed gets a new tag at the next scan, so apps don't go on showing the old one. |
| IMG-2 | An image that doesn't exist, or an unknown item, is 404. |
| IMG-5 | An app may ask for a picture in a size. `width` and `height` are exact, `fillWidth` and `fillHeight` are what it must at least cover, and `maxWidth` and `maxHeight` are what it must fit in. It keeps its shape, unless both `width` and `height` are given, and is never made larger. A number that isn't one is 400. |
| IMG-6 | A smaller `quality`, from 0 to 100, makes a smaller file. A picture with transparent parts keeps them. |
| IMG-7 | A size is made once and kept, and made again when the picture changes. |
| IMG-8 | A film or an episode without a picture beside it has one from its own file: the cover inside it, or else a picture from about a tenth of the way in. The library's options can turn that off. |
| IMG-9 | An administrator can upload a picture for an item, as base64 with the picture's own `Content-Type`, and delete it again. It comes before any other, also when the film was away for a while. Without a picture's `Content-Type` it is 400, and for anyone else 403. |
| IMG-10 | A film's `Trickplay` says which previews there are for seeking: one for every 10 s, 320 wide or as wide as the film, on sheets of 10 by 10. Each shows the film as it is then, or the last picture before that which stands on its own. If only the first picture stands on its own, it supplies all the previews. `/Videos/ID/Trickplay/320/0.jpg` is the first sheet, and `tiles.m3u8` lists them. Any other width or sheet is 404. A film under 10 s has none. |
| IMG-15 | A picture taken from an HDR film has the light and colours of an ordinary screen. |
| IMG-760 | A film or a show may have more pictures: backdrops, a logo, a thumb, a banner, clear art and a disc. They are found by the names that Kodi and others give them, such as `fanart.jpg`, `logo.png` and `landscape.jpg`, or with the film's name in front. There can be several backdrops, also in a folder `extrafanart`, and they keep one order. Each has a tag, needs no sign-in and can be had in a size, as the poster can. |
| IMG-761 | A film's poster may be called like its file, with or without `-poster`, and so may an episode's picture, with or without `-thumb`. That one comes before `poster.jpg`. A season has the pictures called `season01-poster.jpg` and the like in the show's folder, or else those in its own. |
| IMG-762 | An episode and a season say which pictures their show has, so that an app can show those where they have none. |
| IMG-763 | An administrator can upload and delete every kind of picture. A backdrop is added to those there are, and one of another kind takes the place of the old one. Deleting a backdrop takes away the one of that number, or the first. Deleting one that isn't there is fine too. For anyone else it is 403. |
| IMG-764 | `/Items/ID/Images` lists an item's pictures for whoever may see the item: which kind, the number of a backdrop, the tag, the file, and how large it is. |
| IMG-766 | An administrator can give the sign-in page a picture: `POST` and `DELETE /Branding/Splashscreen`, as for other pictures (IMG-9). `GET` has it for anyone while `SplashscreenEnabled` is on in the settings, and is 404 otherwise. |
| IMG-765 | `POST /Items/ID/Images/Backdrop/N/Index?newIndex=M` lets backdrops N and M change places, for an administrator. The order stays after a scan. A number that no backdrop has changes nothing, and a picture of another kind is 400. |
| IMG-767 | Sizes and previews of films that are gone from the library go from the server's data folder too, after the copy of the day (UPDATE-1096). While a film's drive is away, its own stay. |

### Playing the original file

| ID | Behaviour |
|---|---|
| PLAY-1 | The file is sent byte for byte, with its type and length. |
| PLAY-2 | Byte ranges answer 206 with the exact bytes asked for, including open-ended and from-the-end ranges. |
| PLAY-3 | A range past the end is 416. |
| PLAY-4 | `HEAD` gives the length and no body. |
| PLAY-5 | An unknown item is 404. |
| PLAY-6 | Several viewers can read different parts of one file at the same time. |
| PLAY-7 | If the file changed since the client saw it (`If-Range`), the whole file is sent. If it hasn't (`If-Modified-Since`), the answer is 304. |
| PLAY-750 | `/Items/ID/Download` sends the same file for a browser to save under its own name, whatever is in that name, and `/Items/ID/File` sends it without that. Ranges work for both. What has no file, such as a show, is 400 and 404. A version of a film has an ID of its own, and gives its own file. |
| PLAY-3490 | `GET /Peebee/Videos/ID/Key?at=` is for our own players, with `mediaSourceId` for a version. For a recording in MPEG-TS with H.264, HEVC or MPEG-2 it gives the last keyframe that is shown at `at` or before, or the first one if there is none: `Time`, `Byte`, where its packet begins, and `Next`, the time of the one after it, if there is one. Times are microseconds from the film's start. The film is read as it is now, also while it is still being recorded, and `Last-Modified` is the file's own. Everything else is 404, such as a film with an index, or one that would take longer than a quarter of a second: the player then looks by itself. In a recording whose clock starts again somewhere, a moment can be in two places, and that isn't always noticed, so the player goes by the time of the picture that it gets. |

### Choosing how to play

| ID | Behaviour |
|---|---|
| PICK-1 | If the device says it can play the container and codecs, it is told to play the file directly. |
| PICK-2 | If it can't, it is given an HLS address and told not to play the file directly. |
| PICK-3 | A file above the device's bitrate limit is transcoded. |
| PICK-4 | A device can ask for transcoding even when it could play the file. |
| PICK-5 | If the device can neither play the file nor accept a transcode, both are reported as unsupported. |
| PICK-6 | A device's own rules for a codec, such as H.264 only up to level 4.1, are kept. |
| PICK-7 | A device may claim any bitrate up to 2147483647, and the film is transcoded as for any other. A larger number is 400. |
| PICK-8 | AV1 is played as it is by a device that takes it, with that container and sound, and whose rules allow it. |

### Versions of a film

| ID | Behaviour |
|---|---|
| VER-1 | Files in a film's folder that are named after the folder, with ` - ` or `.` or brackets and a few words more, are versions of it: `Film (2001) - 1080p.mkv`. The film is listed once, with a `MediaSource` for each, called by those words. Trailers and parts, such as `cd2`, are not versions. |
| VER-2 | The file that has only the folder's name comes first, then the others by the resolution in their names, the highest first, and then by name. |
| VER-3 | Each version has an ID, with its own tracks and subtitles. An app can ask for one by it, to play it directly or as a stream. An ID that the film doesn't have gives an empty list, and its file is 400. |
| VER-4 | The version that a viewer played last comes first for them the next time. |
| VER-5 | Each version has its own previews for seeking, because a longer cut has other pictures at the same time. |
| VER-7 | A film in several files, `Film (2001) CD1.avi` and `Film (2001) CD2.avi`, or `part1`, `pt1`, `disc1` and `dvd1`, is listed once and starts with the first. `PartCount` says how many there are, and `/Videos/ID/AdditionalParts` gives the others, in order. Each of them plays by its own ID and has its own watch state. No list, search or count has them, and who may not see the film may not see them. |
| VER-6 | Files in one folder with the same season and episode numbers are versions of that episode, called by what each name adds to the part that all of them share. Those with a resolution in it come first, the highest first, then the plain name, then the rest by name. The episode counts once, and is watched once. |

### Which tracks a film starts with

`GET /Items/ID` and `PlaybackInfo` say it in `DefaultAudioStreamIndex` and `DefaultSubtitleStreamIndex`. These
rules are Jellyfin's, measured on 12.4 with 15 films and 90 settings.

| ID | Behaviour |
|---|---|
| TRACK-1 | A user's settings are kept as they were sent. What is left out goes back to what it is for a new user. A value of the wrong kind is 400, and nothing changes. Another user's are 403. |
| TRACK-2 | The sound is the file's default one, unless `PlayDefaultAudioTrack` is off. Then, or without one, it is the first in `AudioLanguagePreference`, however that is written (`fr`, `fre`, `fra`). Failing that it is the default one, or the first. |
| TRACK-3 | The subtitle follows `SubtitleMode`. `None`: none. `OnlyForced`: a forced one. `Always`: a full one, or else a forced one. `Smart`: like `OnlyForced` if the sound is in the user's language, and otherwise like `Always`. These keep to `SubtitleLanguagePreference` if there is one. `Default`: any that is a file of its own, default or forced, and the language only decides between equals. |
| TRACK-4 | Of several that would do, a file of its own comes first, and then a default one. |
| TRACK-5 | What a viewer last chose for a film, as told in progress reports, comes before all that, also no subtitles (`-1`). It is theirs alone. `RememberAudioSelections` and `RememberSubtitleSelections` turn it off, and `None` still means none. |
| TRACK-6 | An app can ask for other tracks in `PlaybackInfo`. A track that isn't there is ignored. A stream has the sound that was settled on. |
| TRACK-7 | A device that only plays a file's first sound (`IsSecondaryAudio`) gets a stream when another is wanted. |

### Transcoding (HLS)

| ID | Behaviour |
|---|---|
| HLS-1 | The stream is H.264 video and AAC audio, and lasts as long as the original, within 0.7 s. |
| HLS-2 | The playlist lists the whole film from the start, so a player can seek anywhere. |
| HLS-3 | Asking for a late segment first works, and its timestamps match its place in the film. |
| HLS-4 | Two viewers can transcode the same film at different places without disturbing each other. |
| HLS-5 | When a viewer stops, their temporary files are gone within 15 s. |
| HLS-6 | The playlist needs a sign-in. |
| HLS-7 | A picture that the device can decode is copied into the stream, not encoded again. |
| HLS-8 | Going back to an earlier place works, and so does asking for pieces in any order. |
| HLS-9 | A device that takes AV1, HEVC or VP9 in fragmented MP4, but can't play the file, gets the picture as it is, wherever it lists that. If the device excludes hev1, send compatible hvc1 and dvh1 files directly and repackage hev1 as hvc1. On upgrade, read missing HEVC tags from existing MP4 files. Keep Opus, FLAC and the sounds of MPEG-TS too. The playlist has `#EXT-X-MAP`, and the list before it names the tracks and says whether they are HDR. |
| HLS-10 | Each piece of such a stream is at its own place in the film, also when it is asked for first. No picture is early or late, whatever order the film keeps them in. If the MP4 header arrives first, start copying at the saved position. |
| HLS-11 | Without such a device, or above its limit, the picture becomes H.264. |
| HLS-12 | A stream of an HDR film (HDR10 or HLG) says that it is ordinary video, in BT.709. |
| HLS-1340 | `peebee --check-video` tries what the graphics chip of this computer can do. It makes films of its own, one of each common kind, converts each in software and in every way that the chip might do it, and prints for each how fast it was and whether the right pictures came out, or why it failed. It names no files and no people, works without a chip too, and leaves nothing behind. |
| HLS-1341 | When an administrator chooses VA-API as hardware acceleration, in the settings as in Jellyfin (`HardwareAccelerationType` and `VaapiDevice` in `encoding`), a picture that has to be encoded is read, made smaller and encoded on that graphics chip, from the next film on — including drawn-in picture subtitles (`overlay_vaapi`) and HDR films (via Vulkan `libplacebo`, or VA-API with software HDR colours when Vulkan isn't available). As in Jellyfin it is off until then, and everything with the other kinds of acceleration stays in software. |
| HLS-1342 | If the chip isn't there, refuses a film, stops in the middle, or keeps a viewer waiting for 10 s, the film goes on in software at the same place, with every second right, and the log says so. |
| HLS-3230 | Experimental, for our own apps, and only when our own protocol is on (PROTO-3230): a piece may be asked for with another `VideoBitrate` than the one before it. With `Joined=1` it goes on where that one ended, with every picture once and no gap in the sound, and what still made pieces at the old rate ends at once. |
| HLS-13 | Playing starts and goes on with the right picture in films without an index too, such as recordings in MPEG-TS, and in old AVIs. |
| HLS-14 | Whoever asks for a piece gets it, also when somebody else has waited for another one in vain, or has long gone. |
| HLS-1190 | The stream ends where the film does, also with a subtitle drawn in that never says when it ends. |
| HLS-1191 | An interlaced film says so, a device that can't show one gets a stream, and when the picture is encoded, the two halves of each picture become one without ragged edges. |
| HLS-1192 | A film whose dots are wider than they are high, as on a DVD, says so and how it looks (`16:9`). Pictures taken from it, previews and streams that are encoded have the right shape, in ordinary dots. |

### Subtitles

| ID | Behaviour |
|---|---|
| SUB-2 | A device that can load WebVTT is given the address of each text subtitle, and that address works as it is. |
| SUB-3 | The same subtitle can be had as SRT, and as the list in JSON that Jellyfin's web client draws. A device that can only load SRT is given that address. One that reads the subtitle in the film itself is told so (`Embed`), if it gets the film as it is. |
| SUB-1 | A text subtitle inside a video is served as WebVTT, with its original text and times within 0.1 s. |
| SUB-4 | An SRT, WebVTT or ASS file next to a video is one of its subtitles if its name starts with the video's, up to a dot: `Film (2020).en.srt` for `Film (2020).mkv`. Files with nothing to show in them are left out. |
| SUB-5 | The rest of the file's name says the language (`en`, `eng` or `english`), and whether it is `default`, `forced` (or `foreign`), or for the hearing impaired (`sdh`, `cc` or `hi`). Other words are its title. |
| SUB-6 | Subtitle files come first in the list of tracks, by name, and the video's own tracks are numbered after them. A subtitle file is the one to start with: the one marked `default`, or else the first. |
| SUB-7 | A subtitle file's words are sent right, also when it was written in an older encoding, such as Windows-1250 for Czech, or in UTF-16. Two apps can ask for it in two forms at once. |
| SUB-8 | A scan finds subtitle files that were added, and forgets those that were removed. The film keeps its ID. |
| SUB-9 | Choosing a sound track goes by the numbers in the list, also when there are subtitle files. |
| SUB-10 | A picture subtitle (PGS from a Blu-ray, VobSub from a DVD) that a device can't show is drawn into the stream, at its place and time. One made for a larger or taller picture is made to fit, with nothing cut off. Without it, the device still gets the file. |
| SUB-11 | A device that shows ASS itself is given it with its styles, from a file or from inside the film. |
| SUB-12 | A device that shows PGS itself is given it as a file of its own, and plays the film directly. |
| SUB-13 | `/Items/Filters2` lists the languages of the sound and of the subtitles in a library's films or episodes, by name, with `und` for a track that doesn't say. Each of them narrows a list to what has it. An item without subtitles has no `HasSubtitles`. |

### Watch state

These rules are Jellyfin's, measured on 12.4. "Stop" is where the viewer stopped, as a share of the
running time.

| ID | Behaviour |
|---|---|
| WATCH-1 | Marking watched or unwatched sticks, and clears any resume point. Marking a show or season marks all its episodes. |
| WATCH-2 | Favourites can be set, listed and cleared. Marking something that isn't there is 404. |
| WATCH-3 | Films of 5 minutes or more: a stop before 5% keeps nothing, a stop from 5% to 90% keeps the resume point, a stop after 90% marks it watched. |
| WATCH-4 | Anything under 5 minutes never has a resume point. A stop after 90% marks it watched. (Before that, see DIFF-10.) |
| WATCH-5 | Progress reports save the resume point while playing, so a crash loses little. |
| WATCH-6 | "Continue watching" lists items with a resume point, most recent first. |
| WATCH-7 | Starting to play adds one to the play count. |
| WATCH-8 | Rewatching something keeps it watched, and gives it a resume point too. |
| WATCH-9 | Reports need a sign-in. |
| WATCH-10 | "Continue watching" and "Next up" keep to the library asked for, and "Continue watching" to the kinds asked for. |
| WATCH-1220 | `POST /UserItems/ID/UserData` sets what is kept about an item for this user: `Played`, `PlaybackPositionTicks`, `PlayCount`, `LastPlayedDate` and `IsFavorite`. Only what is sent changes, and a place is kept as it is, without the rules of WATCH-3. Of a show or a season it only takes `IsFavorite`. A value of the wrong kind is 400. |

---

### Plugins

A plugin is a folder in `plugins` in the data folder, with `plugin.toml`, which says what it is and what it needs, and `main.lua`. The guide is [docs/plugins.md](docs/plugins.md).

| ID | Behaviour |
|---|---|
| PLUG-1 | `/Plugins` lists the plugins as Jellyfin does its own, with what each may do in plain words. A new one is disabled until an administrator enables it, and only administrators may do any of this. What it brings along itself can't enable it. |
| PLUG-2 | An enabled plugin hears of what it wants to hear: a film started, stopped or finished, something new in the library, someone signed in, a user added, the server started. Each event says who and what. |
| PLUG-3 | It reads the library, and hears who watches what, only if it says so and an administrator agreed. If a new version wants more, it is disabled until an administrator agrees again, also if the settings were written by hand. |
| PLUG-4 | It reaches only the websites it names, also after a redirect, and never this computer or the home network, unless the administrator allows that address. |
| PLUG-5 | Its settings can be read and changed. A secret one is never shown again, and an empty one in its place changes nothing. While its files can't be read or are damaged, asking for them and changing them is 500, and nothing is written. |
| PLUG-6 | One that hangs, takes too much memory or fails is ended, and nobody else notices. After five failures in a row it is stopped, `/Plugins` says so, and the log says why. |
| PLUG-7 | What it logs is in the server's log, with its name. A changed file counts from the next event on. Deleting one takes its folder and its settings away, and nothing else. |

### Live updates

An app can keep a WebSocket open at `/socket?ApiKey=...`, to hear of changes made elsewhere.

| ID | Behaviour |
|---|---|
| LIVE-1 | The socket needs a sign-in. An ordinary request to its address is 404. |
| LIVE-2 | The first message, `ForceKeepAlive`, says within how many seconds the app must send something. A `KeepAlive` is answered with one. No two messages have the same `MessageId`, even after the server was restarted: some apps pass over what they have had. |
| LIVE-3 | When something is watched, stopped, marked or made a favourite, every socket of that user hears it, with the new state of the item and of its season. Nobody else does. |
| LIVE-4 | Signing out closes that sign-in's sockets. A password change and a deleted user do the same. |
| LIVE-5 | Broken messages, and connections that vanish, harm nobody else. |
| LIVE-6 | When films or episodes come, change or go, every open socket hears which ones, in `LibraryChanged`. |

### Watching together

Jellyfin calls it SyncPlay. A few devices form a group, and the server tells their sockets what to do and at which
moment to do it, so they show the same picture without talking to each other.

| ID | Behaviour |
|---|---|
| SYNC-1 | Anyone signed in can start a group, see which there are, join one and leave it. A device is in one group at a time. Everyone in it hears who comes and goes, and a group ends with its last member. Asking for something outside of a group, or for a group that is gone, is answered on the socket (`NotInGroup`, `GroupDoesNotExist`). |
| SYNC-2 | A list of films goes to everyone, with the one to start and where. Once all have loaded it, they are told to start at one moment, half a second or more from then. Whoever is more than half a second off the place is sent to it first, and whoever loaded another film gets the list again. |
| SYNC-3 | Anyone can pause, go on, jump and stop, for all. Going on gives twice the time that the slowest connection takes, by `Ping`, and at least half a second. After a jump everybody waits for all to be ready. A jump past the end goes to the end. |
| SYNC-4 | When someone has to load, or joins, the others pause until that is done or they have left. Asking to go on twice doesn't wait any longer, and nobody waits for a device that said so (`SetIgnoreWait`). |
| SYNC-5 | Everyone can add to the list, put the next film in, move, take out, shuffle, repeat, and go to another film. A request for the next one counts only if it names the one that plays, because every device sends it when a film ends. Without the one that plays, the one before it does. |
| SYNC-6 | An administrator can say whether someone may start groups, only join them, or neither (`SyncPlayAccess`). A group with something that a user may not see is hidden from them, and a list with something that a member may not see isn't taken. |
| SYNC-7 | Closing the app, with its last connection, or signing out leaves the group. |
| SYNC-8 | `/GetUtcTime` gives the server's time to anyone, so that devices can set their clocks by it. |

### Our own protocol, experimental (#320)

Our own apps can talk to our own server in our own way. Jellyfin's way stays whole beside it, and is what everybody else uses.

| ID | Behaviour |
|---|---|
| PROTO-1 | It is off until an administrator turns it on, and stays as it was set after a restart. Only administrators see or change that (`/Peebee/Protocol`). |
| PROTO-2 | When it is on, the answer to `/UserViews` (or `/Users/ID/Views`, its older address), which our apps ask for first, also says which version the server speaks (`Peebee-Protocol: 1`). Only our own apps are told, and nobody without a sign-in. The answer itself is the same as before, and when it is off, so is everything that comes with it. |
| PROTO-3 | A socket that speaks it is asked for at `/socket` with `Sec-WebSocket-Protocol: peebee.1`, and the server says so in its answer. When it is off, or for any other word, the socket is Jellyfin's, as ever. A sign-in can have four of ours at a time, and a fifth is 429. Turning it off closes the sockets that speak it, and no others. |
| PROTO-4 | A browser opens such a socket with a ticket (`POST /Peebee/Ticket`), so that no sign-in stands in an address. A ticket opens one socket, once, within 30 s, and nothing else. The socket counts as the sign-in that asked for the ticket: it has the same rights and ends with it. A sign-in can have four tickets at a time. When it is off, there are none. |
| PROTO-5 | On such a socket an app asks what it would ask by HTTP, and gets the same answer: the same status, kind and content, packed if the app says that it may be. Changes count at once. Each question passes the same checks anew, so a right that was taken away counts from the next question on. |
| PROTO-6 | Only what is on a list may be asked this way, and everything else is 421: signing in, setting up, files, pictures, and whatever takes long. A question that carries another sign-in, or a path that no request could have, is 400. |
| PROTO-7 | Several questions can be open at once, up to 32. Their answers come in parts of at most 16 KB, in turns, so that a large one holds up no small one. A megabyte comes unasked, in all answers together, and after that only as much as the app says it has room for. While 8 MB of answers wait on a socket, the next question waits too, so that nobody can fill the server's memory. An answer that isn't wanted any more can be dropped. |
| PROTO-8 | A message that breaks the rules ends that socket, with a code that says why, and harms nobody else. |
| PROTO-3230 | When it is on, the address of a film that has to be encoded says `Follows=1` to our own apps, and so do its pieces. Then each piece may be asked for at another rate (HLS-3230). Off, `Follows` and `Joined` mean nothing. |

## Speed

Speed is a requirement, not a hope. `perf/bench.mjs` measures a server holding 2,000 films, pinned to
one core. `perf/floor.c` does the same work with no server around it: answers already in memory, files
by `sendfile`, `ffmpeg` alone. That is the **floor**. Beating Jellyfin is the easy part. What we chase
is the distance to the floor, because all of it is overhead.

| ID | Behaviour | Jellyfin | Floor | First target |
|---|---|---|---|---|
| PERF-1 | From starting the program to its first signed-in answer | 7.0 s | | 50 ms |
| PERF-2 | Memory when idle | 276 MB | | 15 MB |
| PERF-3 | Memory after a heavy load, and while streaming | 439 and 452 MB | | 30 MB |
| PERF-4 | CPU time and wake-ups when nobody is using it | 150 ms a minute, 3 a second | 0 | 1 ms, 0.1 |
| PERF-5 | Answers a second: an item, a list of 100, a search, the latest | 36, 27, 35, 41 | 72,000, 38,000, 92,000, 107,000 | half the floor |
| PERF-6 | The slowest 1% under load, and one answer alone | 317 to 563 ms, and 23 to 49 ms | 2 to 3 ms | twice the floor, and 0.2 ms |
| PERF-7 | Sending files: 50 viewers, one download, and CPU per GB | 91 MB/s, 747 MB/s, 1.38 s | 4,639, 1,026, 0.44 | within 10% of the floor |
| PERF-8 | First scan of 2,000 films, and CPU for a rescan with no changes | 135 s, 4.2 s | 0.03 s | 1 s, 0.05 s |
| PERF-9 | First picture of a transcode, and a seek where the video can be copied | 419 ms, 198 ms | 153, 120 | within 10%, and the floor |
| PERF-10 | Installed size, without ffmpeg | 234 MB | | none, only watched |

`perf/client.mjs` measures the web client with its own server behind it, in Chrome, as a person would
use it. The library has 2,000 films with posters. The floor is the same Chrome with a page that has only
the boxes, the posters or the film, and no app. Times are from the press to the frame that shows it.
CPU and memory are for all of Chrome's processes, so most of the floor is Chrome itself.

| ID | Behaviour | Jellyfin | Floor | First target |
|---|---|---|---|---|
| PERF-11 | What the sign-in screen loads, and its time on a first and a later visit | 120 requests, 2,115 KB, 1,340 and 1,144 ms | 2 requests, 1 KB, 43 and 37 ms | 13 requests, 400 KB, 100 and 70 ms |
| PERF-12 | From a press to the library, to a film, and back | 1,168, 164 and 360 ms | 136, 29 and 50 ms | one frame more than the floor |
| PERF-13 | Scrolling 6,000 pixels of posters: late frames, and CPU | 23%, 4.2 s | 0%, 1.7 s | 1%, 1.5 times the floor |
| PERF-14 | Memory after scrolling, and while playing | 784 and 610 MB | 597 and 593 MB | 100 MB more than the floor |
| PERF-15 | CPU when nobody touches it | 1,530 ms a minute | 270 ms | 60 ms more than the floor |
| PERF-16 | From "Play" to the first picture, and CPU while playing | 705 ms, 16.3% | 88 ms, 13.5% | one frame more, 1.2 times the floor |

`perf/jump.mjs` measures a jump in our web and Linux clients, and in Jellyfin's own web client: from the press
on the slider to the frame that shows the right second. The films are 4 minutes in 1080p and show which second
it is. Each time is the middle one of 20 jumps, and then what 1 in 20 is slower than. A jump that hasn't come
after 20 s counts as 20 s. The files are on the same machine, which has two cores and no graphics chip.

In the Linux client, `perf/duel.mjs` measures more exactly, with `e2e/eye.c`: from a real press to the first and to the
exact picture, by the number that each picture of a film carries, in turns with mpv, and in a demanding film of two
hours as well as in an easy one. `perf/jump.mjs` watches 60 times a second through a pipe, which adds about 40 ms. Both players start each seek scenario at the
same point and get the same requested times and waits in the same order. The comparison interval
resamples matching blocks of ten seeks, using only pairs where both players showed the right
picture and recorded the measured event. Wrong and missing pictures are counted separately.

For decoder recovery, `e2e/run.sh film` checks that every planned stop happens, even if a picture arrives first.
`peebee-try --kill N` stops the helper on every Nth jump and reports the time from issuing the stop to accepting
the final picture after restart. It also counts stops and recovered pictures separately. This measures the
headless decoder and client core.

| ID | Behaviour | Jellyfin | First target |
|---|---|---|---|
| PERF-17 | A jump back by 3 s, which the player holds already | 187 and 435 ms | 50 and 100 ms |
| PERF-18 | A jump in a film that needs no encoding: the file as it is, repacked, and a recording without an index | 201 and 405 ms; 187 and 509 ms; 196 and 368 ms | 200 and 400 ms |
| PERF-19 | A jump in a film whose picture has to be encoded | 1,812 ms, and 1 in 20 never comes | 500 ms and 1 s |

With `PEEBEE_DRAW_COUNTS=1 node perf/client.mjs peebee browse,idle`, the web
client benchmark counts calls to the web host's paint function, including
repaints. It reports separate counts for sign-in through Home, the first
library open, the first film open and Back to the library. The idle count
covers 20 seconds after the library settles. Chromium's precise JavaScript
coverage affects execution time. This diagnostic prints its measurements
and leaves saved results unchanged.

The Peebee Chromium browse benchmark with its default 2,000 generated films
checks these ceilings for the first navigation. Requests and encoded bytes
are charged to the action that started the request, including any redirect.
Home includes submitting sign-in. Opening a film also fetches its larger poster
(APP-17). The benchmark shows the whole page total and checks the two parts
separately. KiB are 1,024 bytes.

| Action | HTTP requests at most | Encoded response bytes at most |
|---|---:|---:|
| Sign-in through Home | 29 | 256 KiB |
| Open the library | 33 | 448 KiB |
| Open a film, information | 1 | 2 KiB |
| Open a film, larger poster | 1 | 32 KiB |
| Back to the library | 1 | 128 KiB |

A result more than 10% worse than our own best fails, even if it meets the target. When a target is
met, tighten it.

Numbers are from one 2-core 2.1 GHz virtual machine. They only compare with others from the same
machine, and `e2e/run.sh perf` refuses to mix them.

`perf/bench.mjs ab` and `noise` accept a Git reference or an absolute path to an already-built
Peebee executable for each input. The executable runs from its installed directory. Each
measurement in these commands writes its results to a fresh temporary file.

`PEEBEE_FILE_COUNTS=1 node perf/client.mjs peebee start,browse` reports successful
regular-file `read` and `pread` calls and their bytes during the first visit to
each screen. Peebee's database and its side files have separate counts. The intervals
include reads served from cache and any background reads by the server. This
diagnostic writes its report to standard output only.

---

## Hard days

These are too slow or too rough to run with every change. They run every night, and when asked for:
`e2e/run.sh wide`. They say how Peebee holds up, so they don't run on Jellyfin.

| ID | Behaviour |
|---|---|
| HARD-1 | No request, however malformed, stops the server or its answers to others. |
| HARD-2 | 150 viewers who stop reading and 150 callers who never finish cost no CPU and hold up nobody. When they go, so does all they used. |
| HARD-3 | Killed at any moment while saving, it starts again with everyone still signed in. |
| HARD-4 | If ffmpeg is killed in the middle of a film, the viewer's next request starts it again. |
| HARD-5 | 5,000 films are found, listed without gaps or repeats, and ready again within 5 s of a restart, in under 80 MB. |
| HARD-6 | 200 damaged films are all listed, and the scan ends. |
| HARD-7 | Strangers who send long bodies in tiny chunks, and never finish, cost next to no CPU and hold up nobody. |
| HARD-8 | When more strangers connect than there are places, and say nothing or don't read what they asked for, everyone else still gets in. Films and apps' live updates go on. |
| HARD-9 | While the first scan of 20,000 films is found and saved, nobody waits longer than 0.15 s for an answer. |
| HARD-1200 | While the disk is full or broken, films go on playing. What was answered with success is kept, and saved as soon as the disk works again. What can't be saved and wasn't promised is 500. |
| HARD-1201 | Once the disk works again, saving does too within a few seconds, without a restart. The log says in plain words when saving stops and when it works again. |
| HARD-1202 | A scan that couldn't be saved, or couldn't read a folder or a film for a reason that may pass, is repeated by itself: after 1, 2, 4 seconds and so on, ten times in all, and at once when saving works again. |
| HARD-1203 | If the database can't even be read at the start, or the server isn't set up yet, it says where the database is and what to look at, and stops. |
| HARD-1204 | While the disk is full, a piece of a film that has to be converted is 500, never an empty answer. Once there is room, the same player gets the real one. |
| HARD-1205 | On a full or read-only disk the server starts all the same. People sign in and films play, and the log says that nothing can be saved. What waits is saved once the disk works, without a restart. |
| HARD-1206 | While a network drive hangs, a scan of it or looking through its folders keeps nobody else from signing in or watching what is elsewhere. |
| HARD-1207 | A server that is told to stop saves everything first, and only then waits for what is still at work, which may be stuck with a drive that is gone. |
| HARD-1208 | While a network drive hangs, films, posters and a new library on it wait or are refused, and nobody else notices: what is elsewhere plays, and people sign in. When a few wait already, whoever else asks for something on that drive gets 503 at once. After a minute, those who wait do too. |
| HARD-1209 | A film from a network drive that hangs for less than a minute goes on where it was, with every byte right. |
| HARD-1210 | When a film is deleted while someone watches it, their next piece is 404, and so are its subtitles. They can watch another. |
| HARD-1880 | If a scan ends the server twice at the same file or folder, the next start leaves that one out, says so in the log, and lists the rest. What was listed from there stays listed. Another name for it, or another version of Peebee, tries it again. Ending once, as in a power cut, leaves nothing out, and neither does a server that was told to stop and had to be killed, because a drive hung. |
| HARD-1211 | When more people need a film converted than there are ffmpegs, the others wait for their turn, and nobody is refused. Whoever runs out of film soonest comes first. The same goes for subtitles that have to be taken out of a film. |
| HARD-1212 | If the copy of the day falls due while nothing can be saved, the server answers everybody as before once the disk works again, and makes the copy then. |
| HARD-1213 | While the copy of the day of a large database is read through, people are answered as fast as ever. |
| HARD-34940 | A film goes on when the sound server is killed, or stops answering. Once it is back, so is the sound, in its place, within 3 s. |
| HARD-34941 | While every core of the computer is busy, the sound of a film stays within 40 ms of its picture. |
| HARD-34942 | A hundred pauses, jumps and changes of speed at random moments: no click, and the sound is in its place afterwards. On PipeWire too. |
| HARD-34943 | A film in the app's own player, and somebody who jumps, pauses, mutes and changes the loudness at random moments for a minute: whenever nothing was pressed for a second, the sound is within 60 ms of its picture and no second is silent, or nothing is heard if it is mute. |
| HARD-12000 | When memory runs out, the system ends ffmpeg. What can't be converted then is 500 and works for the same player once there is room. A film that was being looked at, also one of several versions, gets its length by itself within seconds, and its picture when an app asks again. The log says in plain words what happened. |
| HARD-12001 | Without ffmpeg the server starts all the same, and says so in the log. Films play on devices that can show them as they are, and converting is refused. Once ffmpeg is installed, it is used without a new start. |
| HARD-34900 | However a recording is damaged, cut short or put together, asking where to begin reading it (PLAY-3490) answers within a second, with a place in the file or with 404. |
| HARD-34901 | On a line that is cut, hangs, is slow or is refused, a player that asks again from where it was gets every byte of the film right, also when the server starts anew in the middle. A film that was replaced comes whole from its start, never as a mixture of both. Afterwards the server holds none of the files open. |

---

## Clients

The same behaviours hold for web and native. **Quoted names are exact**: they're the control's text and
the name a screen reader gives, and the tests find controls by them.

### Starting and signing in

| ID | Behaviour |
|---|---|
| APP-1 | The sign-in form centers "Name", "Password" and "Sign in". The native client also has "Server" when adding one. On iOS it uses the URL keyboard. When the keyboard closes, the form returns to full height without stretching the logo, text or buttons. Taps land where the controls are drawn. In short landscape views Back sits beside the centered form. Return reveals the next empty field above the keyboard. The web client uses the server it came from. |
| APP-2 | The password is never shown, on screen or to a screen reader. |
| APP-3 | A wrong name or password shows "Wrong name or password" and keeps the name. Editing either field clears that answer. While waiting for the new answer it says "Signing in". The fields and button stay in place. Editing the server address clears the previous server’s error and retry button. |
| APP-4 | If signing in fails because the server is unreachable, "Can't reach the server" appears with "Try again". The client doesn't freeze or close. |
| APP-2860 | When the server is back, the page goes on by itself: what couldn't be loaded is loaded, and "Can't reach the server" goes. The same goes for a proxy that answers 502, 503 or 504 in the server's place. Until then one small question asks whether it is back, after a second at first and at most every half a minute, and in a browser never while the page can't be seen. It says nothing about who asks. A change that got no answer isn't sent again by itself, and nobody is signed in by it. |
| APP-2861 | What comes, changes or goes at the server shows by itself on home, in a library and on a film's page, in the web and Linux app: a second after the server tells of it, and then at most every ten seconds, however much is new. The place in the list stays. A list in random order stays as it is until somebody asks for another. |
| APP-2862 | When that line to the server breaks, the app opens it again, after a second at first and later at most every half a minute, and then looks whether it missed something. In a browser it ends when nobody has looked at the page for a minute, and comes back with them. It ends when somebody signs out. |
| APP-2863 | What the same person watches, marks or makes a favourite on another device shows by itself too, within a second or two: on the buttons of a film's page, in the lists, and in "Continue watching" and "Next up" on home. Nothing leaves or enters a filtered list while somebody looks at it. On iOS, returning refreshes progress even if the viewer closes a paused film. After paging, keep the visible title when the list changes order. At the front, show the latest title. A local seek takes precedence over a late reply. |
| APP-5 | After signing in, closing and reopening the client goes straight to the home screen. For the first two seconds, the client retries connection failures quietly while restoring the session. If the saved server gives no answer, the client tries its address again alongside the other ports. One matching public reply resumes loading Home. |
| APP-6 | "Sign out" returns to the sign-in screen, ends the token on the server, and is remembered after reopening. If this account has downloads, first ask before removing them. |
| APP-7 | If the token stops working, the client returns to the sign-in screen and says "Please sign in again". |
| APP-8 | Peebee has its icon: in the browser's tab and on a phone's home screen for the web client, and in the desktop's menu and for its window for the native client. |

### Finding the server

For the clients that ask for a server. The web client comes from its own, so it has nothing to look for.

| ID | Behaviour |
|---|---|
| APP-1540 | An address without a port, such as `nas`, is tried at all the places where a server could be, at the same time: ports 8096 to 8105, 8920 (HTTPS), 443 and 80. Who doesn't answer within two seconds isn't there, and keeps nobody waiting longer. If one server answers, it goes on with that. One that answers in several places is one server, and HTTPS is preferred. A Jellyfin and the Peebee that took over from it are two, though they have the same ID. |
| APP-1541 | If several answer, each is a button with its name, whether it is Jellyfin or Peebee, Jellyfin's version, and its address. No name or password is sent before one is chosen. Where they don't all fit in the window, "More servers" shows the next ones. |
| APP-1542 | An address with a port means that port. If no server is there, the client says so, and offers those that it finds on the same computer. It never goes to one by itself. |
| APP-1543 | The Linux client's sign-in screen lists the servers on the network and on this computer, without anything being typed. "Add server" uses the nearby answers already in and still to come, without starting discovery again. Choosing one fills in "Server". |
| APP-1544 | A server that you are signed in to is found again if it has moved to another port, and you stay signed in. |
| APP-1545 | The saved sign-in only goes to the server that it is from, which is known by its ID. Before that is certain, nothing of it is sent, not even your name. If another server is in its place, the client says so, and "Try again" looks again. |
| APP-1546 | A server that was saved with HTTPS is never tried without it. |
| APP-6070 | The native client remembers every server used to sign in. Signing out keeps the name and address. It opens on the last server used, even when several are saved. A valid session goes straight to Home. Otherwise the server is named, the last user name is filled in and Password has focus. The web client always uses its own server. |
| APP-6071 | The native client can switch between saved servers without signing out. Each server keeps its own sign-in, even with Jellyfin and its migrated Peebee copy running together. A saved server that is offline stays available for another try. One that got a new address can be signed in to there, whatever the old one was called. Removing one clears only its local sign-in and ends its session if the same server can be reached. |
| APP-6072 | A previous version’s sign-in still works. An unreadable list leaves the sign-in screen usable. Saved sign-ins are private to this user and contain no passwords. Before restoring a session, check the server’s identity and preserve HTTPS, also after switching. |
| APP-6073 | With no saved servers the native app starts on nearby servers and "Add server". "Add server" is centered across the window, within easy reach, and stays in place as nearby servers appear. On sign-in, a back arrow at the top left, named "Back" for screen readers, opens the list. Escape does the same. |
| APP-6078 | In the native client, "Switch server" in Settings opens the server list. Servers used to sign in appear immediately from local storage. Discovery lists only other servers below them. Each row shows a name and the full address, even in a narrow window. The current server and a server that cannot be reached are identified in words. "Add server" opens the address field. Removing a saved server is separate from choosing it and asks for confirmation. |

### Setting up a server

| ID | Behaviour |
|---|---|
| APP-40 | A server that nobody has set up shows "Welcome to Peebee" instead of the sign-in screen, with "Name", "Password", "Confirm password" and "Create account". The first account is labelled as an administrator. The form stays centered and scrolls when space is short. The native client shows it once it knows the server's address and "Sign in" is pressed. |
| APP-41 | An empty name or password, or two passwords that differ, are said in words, and nothing is sent. |
| APP-1240 | "Find a folder" takes a whole path too, for a folder that the server may read behind one that it may not. Enter in the box opens that path. Each folder opens at the top. Until it opens, "Add library" cannot add the previous folder. Enter on Back still goes back. What is typed there while the server's folders are still on their way stays. If a home folder is closed, the app says how to let Peebee through. |
| APP-43 | After "Add library" the films appear on the home screen by themselves as they are found. |
| APP-44 | Administrators have "Add library" in Settings. Nobody else does. |
| APP-42 | After that you are signed in and asked for your first library: whether it holds films, shows or music, its name, and its folder, which you choose by looking through the server's folders. "Add library" waits until the last folder you chose has opened. An earlier reply cannot change your choice. On a phone in landscape, the folders fit beside the fields. "Back" leaves it for later. |
| APP-792 | An administrator can choose Music when adding a library. The library is called Music unless they name it. They can open its albums from Home. An album opened during the scan refreshes when it finishes. |
| APP-710 | In Users, "Add user" lets an administrator create an account with a name and a password. The new account is not an administrator. Its limits open at once so the administrator can choose the libraries before sharing the password. |
| APP-713 | In Users, "Remove user" lets an administrator remove another account after confirming whose account will go. Cancel leaves it alone. Nobody can remove themselves or the last administrator who can sign in. Removing a person signs them out and leaves the media files alone. |
| APP-800 | Administrators have "Users" in Settings, which lists each name and access summary. Names, permissions and summaries wrap to fit the screen. Nobody else has it. |
| APP-801 | Selecting a name opens Permissions. Switches take effect immediately for signing in, being an administrator, playing, downloading, using it away from home, and which libraries they see. Maximum age rating shows when unrated titles are hidden. |
| APP-711 | Anyone signed in can change their password from Settings with the current one. The new password must match its confirmation. Back stays visible while editing. Return advances through the fields and submits the confirmation. Other devices are signed out, this one stays signed in. |
| APP-712 | In Users an administrator can set a new password for someone else without the old one. It signs that person out everywhere. |
| APP-802 | If a change wasn't saved, the app says so and shows what the server has. Nobody can switch themselves off, or stop being an administrator. |
| APP-1310 | Only administrators have "Plugins" in Settings. They can see which plugins are installed, what each may do and whether it is on. They can enable or disable one. The app shows what the server saved, and says if the change failed. |
| APP-1230 | If setting up stopped after the account was made, "Create account" with the same name and password goes on from there. With others, the sign-in screen follows and says so. |
| APP-1070 | "Import from Jellyfin" on that first screen shows three steps for starting Peebee with Jellyfin's data folder (see "Moving in from Jellyfin"), and what comes along. "Check import" opens sign-in if setup is complete. Otherwise the screen says "No import found". Nobody can start the move from here, because until setup is finished anyone may be looking. |

Until films can be looked up online, a library added here has all online lookups off, whatever the server.
The warning about privacy comes with that choice (see "Who can see what").

### Finding something to watch

| ID | Behaviour |
|---|---|
| APP-10 | Home has a button for each library, then "Continue watching", "Recently added" and "Everything". A row with nothing in it is not shown. With no libraries or titles to show, Home says "Loading libraries…" while it waits and "No libraries available" once the server has answered. "Continue watching" has one row of unfinished titles followed by next episodes. On desktop, scrolling sideways over a picture or title moves the row continuously. A short scrollbar between the heading and the arrows fades in as the row moves and fades out when it stops. The arrows page through the row. Vertical scrolling still moves Home. An episode that was begun is in it once. "Recently added" takes a single row. "Playlists" and "Collections" have a button as soon as there is one to see. Recently added expands to show more. The Home shortcut returns from a library or a detail page. |
| APP-1115 | "Playlists" and "Collections" list them by name. Opening one lists what is in it, in its own order, with a film as often as it is in there. It has an address in a browser, and "Back" returns to the others. There is nothing to sort or filter here. |
| APP-1116 | "Play all" plays a playlist or a collection from its first film to its last, each from its beginning, and a full screen stays full. A show in it stands for all its episodes. If the server includes songs or albums, play them in list order, with each album in track order. After the last one, or after "Back", the list returns. |
| APP-1117 | "Add to a list" on the page of a film or an episode shows the playlists that this person may change, and for administrators the collections, each with a tick if it is in there. Pressing one puts it in or takes it out at once, and a refusal brings the tick back and says so. A new playlist can be made there, with the film in it. Everybody here can see it, unless "Only I can see it" is on. While the server saves a change, another film still shows its own lists and a new name stays as typed. |
| APP-1118 | Who may delete a playlist or a collection has a button for it on its page. It asks once more, and then the others return. Only the list goes, and the films in it stay. |
| APP-11 | Movies and Shows filter the grid in place. The selected label is the heading. Selecting the active filter clears it. A film library lists every film, sorted by name. The poster grid fills the width between even margins. Two posters fit side by side on a 320-point phone. Back from a film keeps the place in the grid. |
| APP-790 | A music library lists albums and applies Sort and Filter to them. An album shows its songs in track order. Play the album or start with a song. When a song ends the next one plays, and after the last the album is back. Back during a song opens a mini-player with Pause, Resume and Stop. Tab between mini-player controls leaves the list in place. Browser Forward reopens that song at the same place, still paused if it was paused. The player shows the album art. |
| APP-791 | Next song starts the following track at its beginning without leaving the player. It is offered only when another song follows in the album or playlist. Automatic advance keeps the same player open too. A film's saved quality limit does not apply to songs. Previous song returns to the preceding track in the same order. Music plays at normal speed. |
| APP-12 | Titles leave out the year from the folder name: "Red Tide", with 2019 shown separately. |
| APP-13 | "Search" lists matches as you type: films, shows, episodes and, when available, albums and songs. Matching shows appear first, with their episodes inside the show instead of repeated in the results. When the keyboard leaves too little height for posters, Search shows selectable titles above it. Search keeps keyboard focus when it moves to another row or the keyboard leaves too little room for open details. On iOS, replacing accented letters, flags or emoji keeps the whole replacement. Clear returns to Home. While typing, the last matches stay visible until new results arrive. An obsolete search error never blocks the latest query. With none, it says "Nothing found". |
| APP-14 | Where both fit, Home, search and movie and show grids open video details below the selected row. Choosing the same card again closes its details. Scroll only enough to reveal them while keeping the selected thumbnail visible, also when resizing moves the card to another row. Late details leave a manual scroll alone. Show more expands the plot and cast, with circular photos or initials. A film's page shows its title, year and running time, with "Play", "Mark watched" and "Favourite". With a resume point it also has "Resume from 1:40" and shows how far along it is. Films and episodes show the genres, a few lines of the plot and the main cast when the server has them. |
| APP-15 | "Mark watched" and "Favourite" change at once to "Mark unwatched" and "Unfavourite", and the server agrees. Closing inline details refreshes the list when a change affects it, even if the reply arrived during a resize or while adding the title to a list. If the next selection changes rows, its details follow it. |
| APP-16 | An inline show has a carousel of episodes for each season. Horizontal scrolling moves that season alone. A show's page lists its seasons and episodes in order, each with its picture, number and running time, and with a small tick before "Watched" or how far it is. Only the pictures near the window are fetched. Choosing an episode opens its page. Back returns to the same place in the show. The show name sits above the season and episode number. The name and poster open the show, returning to the same list if it was the previous page. |
| APP-12207 | Above them, "Play" goes on with the show: with the episode begun last ("Resume from 1:40"), or the one after the last that was watched, or else the first. Its name is beside it. On full-page iOS shows, center Play or Resume above the episode number and title, as in "S1E2 - The bay". Hover or focus a thumbnail here or in Continue watching to reveal a translucent Play button at its center. The thumbnail starts or resumes that episode. Its title opens details. |
| APP-17 | A film with a poster shows it. One without shows its title in the poster's place. In a list the title is under it too, because a poster can be a picture out of the film. For an episode that is its show, with the episode below. In a grid the poster and the title open the same page. The Tab key visits them once. The poster is fetched as large as the screen shows it. On a wide screen a film or episode uses the card’s picture until the larger poster arrives. Backdrops and episode stills keep their 16:9 shape. A full backdrop can be 1920 × 1080. On iOS, prepare details and artwork for visible cards before a tap. Show the poster, backdrop, synopsis and first episode rows together on the first frame of a ready title. Keep its backdrop visible while episode details load. Back restores the visible posters immediately. Newer Continue watching positions take precedence over prepared details. For a slow open, show the title and a loading status immediately in an inline panel or after 200 ms on a phone. Show available details within one second even if pictures are missing. |
| APP-18 | The back arrow and the Escape key return to the previous screen. The Peebee icon at the far left goes Home. A thin divider separates it from the arrow. On iOS, full-page show and video details slide in from the right with Back as the only navigation button. Back slides the card out to the right. Skip the slide with Reduce Motion. |

### Playing

| ID | Behaviour |
|---|---|
| APP-20 | "Play" fills the window with the film. The picture is really the film's, and the time moves forward. On iOS, start sound when the picture is ready. Keep the same player through startup, retries and the next episode. Until its first picture, show only Close and the wait indicator. Keep the time and captions from advancing before the first picture. After 250 ms of waiting, show one centered red spinner without a visible label. Repeated jumps land at the final target and keep the pause state. Detect missing video in the visible player at startup and after a seek. Retry from the landing position after one second without a picture. On iPhone, keep Cancel available on the Continue watching card or Close in the native player while it starts. Cancelling or leaving the foreground before playback is ready discards the pending start. The film fits the whole display, centered on black in either orientation. The control shading reaches the display edges while buttons stay clear of the cutout and home indicator. On iOS, video opens with native controls, AirPlay and Picture in Picture on supported devices. Close stops playback, saves the position and returns to the page that started the film. A cancelled swipe keeps playing. Swipe up on a video to browse its details with the picture in place of the poster. Keep playback and pause state while scrolling. Following the show link floats the video over the episode list. Keep the show open through autoplay and when playback ends. Tap the floating video to expand it or choose another episode to switch playback. Returning restores the original orientation. Only the current player can produce audio, including in Picture in Picture. Choose Use Peebee player in Playback settings for the shared controls. The iOS player button switches to native controls without changing the position or pause state. Both players offer the same audio tracks, subtitles, quality, speed and next episode. Show progress while a track loads and keep the old one if the switch fails. Show the selected text once. Temporary iOS captions preserve the saved language on the phone and server. Choosing Off saves it even during a pending switch. Hide the status bar in Peebee playback and when the system controls disappear. |
| APP-1113 | "Sort" above a library orders it by name, date added, release date, length, when it was last watched, or at random, and either way round. The client keeps that for each library, also after it was closed. Changing a setting or sorting another library in a second browser tab keeps this order. A chevron shows whether Sort is open. Changing the order keeps the choices open until the viewer presses Sort, Filter or Escape. |
| APP-1114 | "Filter" above a library shows only what is unwatched or watched, favourites, or some genres. With several genres, one of them is enough. A late response from another library leaves the current genre choices in place. While any of it is on, the button says how many there are, and "Show all" ends it. Changing the order keeps "Filter" in place. On Home and in a library, "Show all" moves below the choices if there is no room for it beside the longest sort name and "Filter" with its count. An empty result says "No matches". It is forgotten when the client closes, because films would seem lost. |
| APP-21 | A file the client can't decode itself plays all the same, transcoded by the server. The Linux app names what its player decodes, so such a file isn't tried first. |
| APP-22 | "Pause" stops the picture and the time. "Play" continues from the same place. The space bar does both. If a failed jump pauses the desktop player, another jump keeps it paused. The player shows a black play or pause symbol in a white circle. |
| APP-23 | Forward and Back (10 seconds by default), and the right and left arrow keys, move the time, and it keeps playing from there. |
| APP-24 | "Resume from 1:40" starts there, within 2 s. |
| APP-25 | Leaving the player with "Back" or Escape, or closing the window, saves the place, also of a film that was paused before it began. The film's page then offers to resume, at once, also when the server is slow to answer. A jump goes ahead of an ordinary position report. It waits at most 2 s for an earlier jump to be answered, long enough for a server that is far away. On closing one tab, a waiting jump goes with the stop, so a late report cannot start playback again on the server. Cancelling the close lets the film play on. Killing the browser can lose the last jump. |
| APP-26 | At the end, the player closes, the film's page returns, and the film is marked watched. If the film was started or resumed from that page with the keyboard, Play has the focus. Whoever marks it as unwatched right then is heard, also when the server is slow. |
| APP-1110 | During the last 20 seconds of an episode, a translucent card fades in over the picture. Its countdown follows playback. Play now skips the remaining credits. Hide dismisses the card for this episode without stopping autoplay. Settings → Playback remembers the next episode style (Episode card by default, Compact or Minimal). At the end the next episode starts immediately, even across seasons, and full screen stays full. The first is marked watched. If nobody could say at its start which one that is, the app asks again once the server has heard a place. After the last one, or if the person turned this off (`EnableNextEpisodeAutoPlay`), the episode's page returns as in APP-26. |
| APP-2020 | A film that breaks off long before its end isn't marked as watched, and is resumed from there. On iOS a permanent connection failure offers Try again. |
| APP-27 | "Subtitles" appears once the server has listed the tracks. The menu lists tracks and Off. C toggles a single track. Picture tracks hide the size controls. For text tracks, − and + at the top set the saved size from 25% to 300% without closing the menu. Dialogue scales with the window. The chosen size carries over to the next episode and survives a restart. The native iOS player has one Subtitles menu. List the server’s tracks and Off with the current choice checked. Offer supported iOS transcription last, only by explicit choice for this playback. Render ASS positions, styles and timing over the video. In plain text, keep signs above dialogue and wrap overlapping fragments into readable lines. In portrait, center captions 16 points below the picture when space permits. Keep the system player’s 20-point semibold text. Identical lines active at the same time appear once. Dialogue stays at the same height above the controls as they hide and return, even when a skip buffers. |
| APP-12211 | A subtitle with styles (ASS) is offered like the others and shows its words, from inside the film or from a file beside it. The Linux client plays the film as it is all the same, also from a Jellyfin server, which would otherwise convert it to draw them in. On desktops with libass the original track draws at its own positions over the video, also after "Try again". The size setting scales dialogue while positioned signs stay in place. With plain text, upper captions stay above the dialogue. The shapes that such a file draws never appear as text. |
| APP-12212 | "Subtitles" offers picture subtitles too, as on a Blu-ray or a DVD. The server draws the one that is on into the film. With another one or none, the film goes on from the same place without it, and the desktop client plays the file as it is again. On desktop and iOS, the current stream plays until the replacement has caught up. On iOS this also applies to audio and quality changes, even when paused. An unsuccessful switch leaves the current stream playing. A picture subtitle needs converted video even if the original file can play. If conversion is unavailable at startup, play the original without that track and say why. On iOS distinguish a missing stream, a server error, a playback failure and a timeout. A later choice supersedes an earlier one. On iOS a replacement starts loading at the viewing position. If it cannot catch up within 15 seconds, playback continues on the current stream. The selector marks a pending choice immediately. Repeating it keeps the same request. Changing audio, subtitles or quality keeps pending choices in the other menus. |
| APP-34952 | A film with several sound tracks has an "Audio" button next to "Subtitles". It lists them by name and says which one is on. The Audio, Subtitles, Speed and Quality menus point to their buttons and stay inside the player. On touch, the selected row appears fully highlighted as soon as the menu opens. Speed opens on whole rows. Long track names widen the menu, then wrap. Pressing another one plays it, from the same place, and it is on again the next time. In an episode it is also on in the others of its show, by its name or else its language, and in no other show. Prefer dialogue over commentary when matching a language. Keep explicit choices and otherwise respect the server default. A film with one has no such button. |
| APP-6930 | If a film runs out of data twice within a minute of playback, "Try lower quality" opens the Quality choices when a smaller one is available. Nothing changes until a choice is made. A stop counts after a second of film has played since starting, pausing, jumping or the last stop. |
| APP-1112 | "Quality" lists "Original" and the sizes that are smaller than the film, from 20 Mbps to 420 kbps, and says which one is on. The choices share the rows as evenly as they can. Arrow keys move between choices from the current quality. Another one goes on from the same place, made smaller by the server, and stays for the next films until "Original" is chosen. A film that is smaller than all of them has no such button. |
| APP-12210 | On "Original" a film plays as the file it is, however many bits a second it has, also from a Jellyfin server. So does a song, whatever the quality for films. |
| APP-34954 | A jump right after "Play", before the film's stream is there, plays from the new place. If the browser cannot buffer the first segment there, retry with conversion at the same place, even if earlier frames are buffered. A pause during loading holds when the film is ready. |
| APP-28 | When a damaged segment prevents the browser from buffering more pictures, retry at the last good position if playback stalls there. If playback fails, "Can't play this" appears with "Back". On iOS, close the system player on failure. Show the title, a reason and "Try again" at the saved position. A black screen is never the only sign. |
| APP-5321 | If playback fails because the film's file is gone, it says so at once: "This film's file is missing", or the episode's or the song's, and that it may have been moved or deleted, or its drive isn't connected. Every other fault says "Can't play this". "Try again" is there as well, for when the drive is back. |
| APP-5300 | "Give feedback" is available after signing in, including in Settings, in the player and on F8. A narrow button can say "Feedback" and keeps its full name for screen readers. A centered dialog opens over the current screen. A film pauses, one box asks "What happened, or what would you like?" and has the focus. "Send" or Enter in the box sends it, also empty. Enter on a button presses that button. Cancel sends nothing, also in the settings for reports. While the server answers, the box says "Sending feedback…" and offers only Close. Then it says "Sent, thank you" with the number, and the film goes on where it was. Where reports can't be sent, or are switched off, there is no button. |
| APP-5301 | "Add anonymous technical details" isn't ticked until somebody ticks it, and stays as it was the last time. Without it only the sentence and the version go out, and nothing is gathered. With it: the system, the screen, what draws, which kind of screen it is on, and what the player does. Never a name of a film, a file, a person or a computer, nor an address or a token. Nothing is asked or sent before a press, and "Show what is sent" shows all of it. A long preview scrolls to the last line. Showing or clearing it keeps the buttons in place. |
| APP-5302 | Without a line a report is kept, and sent once with the next start, under the same number, so that it can't become two. If it is too long or over the hourly limit, the words stay in the box to edit and send again. The reason is visible beside the draft without scrolling, even on a phone turned sideways. If the server can't send it itself, GitHub's page opens in the browser with everything filled in. Nothing else is ever opened. |
| APP-5303 | When the Linux app has ended by itself, it offers a report at the next start, once. |
| APP-5304 | An administrator can give the server a GitHub token there, change it and take it away, so that it sends reports by itself. The box shows dots, the app forgets the token at once, and nobody else has that button. Save, Remove the token and Cancel all fit on a small phone. |
| APP-5305 | At a Jellyfin, the app makes the preview and opens a filled-in GitHub ticket itself. The person submits it there. With no message the title is "Feedback". The server gets neither the report nor a token, and only ticking the box adds details about the app. |
| APP-5306 | If the report is too long for the link, the app waits for the text to be copied before opening GitHub. If copying fails, the draft stays editable and no page opens. |
| APP-1190 | A recording from television, or a DVD, fills the window as far as its shape allows, and moving things in it have no ragged edges. |
| APP-1191 | A film that says it has to be turned, as phones save them, is upright in our own player. |
| APP-12213 | An HDR film (HDR10 or HLG) has the light and colours of an ordinary screen, whether our own player shows the file or our server converts it. A browser at a Jellyfin shows what that sends (DIFF-779). |
| APP-4790 | Without a Vulkan driver the Linux app says that it needs one, and ends. It doesn't crash. |
| APP-4970 | The desktop's menu starts the Linux app from `~/.local/bin`, also where that isn't on the desktop's `PATH`, as on Arch. If the app can't start, or ends with a fault, a notification says how to find out why. |
| APP-29 | The controls sit over soft dark edges. Each symbol has a name on hover and for screen readers. The controls fade after 3 s without the pointer or a key, and return when it moves. A screen reader still finds them. |
| APP-760 | The time line shows played time in red. Use the system slider on iOS and a wide, rounded handle in the shared player. Keep the handle and both times at the latest requested position until the jump lands. The time line grows when pointed at or dragged. Its whole band, at least 40 points high, seeks without pausing. While the slider is dragged, a small picture above it shows the film at that place. The film itself stays where it is until the pointer lets go. The time line shows the loaded range ahead in gray. The desktop app estimates its duration for direct play. |
| APP-1690 | Pointing at the time line, without pressing, shows that place above it: the picture and the time. The time stays just above the slider, below the subtitles. It follows the pointer and goes when the pointer does. Nothing else on the screen moves. |
| APP-1691 | A jump of 10 seconds, with a key or a button, shows the picture and the time of the place it goes to, for as long as the controls stay. |
| APP-1692 | Until the server has made the pictures, and for a film that has none, there is the time alone. Pictures around the place where the film starts are asked for once it plays, and the next ones when the pointer comes near them, but not those that it only flies over. |
| APP-1693 | Subtitles, and the time above the time line, are on a dark box, so they can be read over a white picture too. |
| APP-60 | A film with AV1, HEVC or VP9 keeps its own picture on a device that can show it, also when only its sound or its kind of file has to be converted. On iOS and in browsers that play hvc1 but cannot play hev1, ask Jellyfin to repackage an hev1 MP4 with the original video. Ask for three-second MP4 segments and follow the times in the playlist. A browser with an HDR screen prefers the original HDR video when Jellyfin also offers an SDR conversion. On a Jellyfin resume in the browser, give the first MP4 segment up to 500 ms to respond before fetching the header. Offer H.264 first for conversions when supported. If it can't be shown after all, it is converted. A browser on an ordinary screen needs an HDR picture converted even when it can decode the film (DIFF-779). On iPhone offer fragmented MP4 for compatible HEVC with AAC, AC-3 or E-AC-3. Respect bandwidth limits and subtitle burn-in. On iOS a failed copied stream may retry once with both audio and video copying disabled. |

### Using it

| ID | Behaviour |
|---|---|
| APP-30 | Everything can be done with the keyboard alone, and the focused control is visible. |
| APP-31 | Every control has a name and a role that a screen reader can read. |
| APP-32 | It is usable from 480 × 640 to 1920 × 1080: no control is cut off or out of reach. |
| APP-33 | However long a list is, the Tab key reaches all of it, and the list moves along so that the focused control is in view. "Back" returns the focus to the control that was used to leave. |
| APP-34 | Keep the whole label on a button. Move buttons that do not fit to the next row. If one label is wider than the window, wrap it inside the button and keep its full name for screen readers. A page title that cannot fit beside Back moves below the controls. |
| APP-35 | A screen reader is told when something goes wrong or a search finds nothing, without having to look for it. |
| APP-36 | A slim scrollbar lets the viewer drag through a long list. In a list, the arrow keys move the focus to the film above, below or beside it, across the headings between rows, as in Jellyfin's TV layout. Arrows visit the episodes of an open show between its row and the one below. End and Home scroll to the end and the start and leave the focus where it is, as in both its layouts. The next arrow or Tab goes on from there and brings it back into view. In the search box these keys move the caret, including Home and End in Firefox on a Mac. |

### The sound of our own Linux player

The player isn't in the app yet (issue 349). Its sound is, as `clients/sound`, and is tested by itself: a small program
plays a film without pictures and says which moment of the film is when, and what a sound server puts out is recorded.
`e2e/run.sh sound` runs these, and `e2e/run.sh wide HARD` those that take the sound server away.

| ID | What people notice |
|---|---|
| APP-34940 | The sound is within 40 ms of the picture: from the start, after a jump, after a pause, and at half to double speed. Voices keep their pitch at any speed. |
| APP-34941 | Nothing clicks when the sound starts, stops, pauses, jumps, or changes its speed or loudness. After a pause or a jump the old sound is gone within 60 ms. |
| APP-34942 | Without speakers the film goes on. When the speakers or headphones are unplugged, the sound goes on from the others within 2 s, in its place. |
| APP-34943 | Damaged sound respects the selected volume once it has settled, at normal and changed speeds. What isn't a number is silent. |
| APP-34944 | After any jump the film's sound begins with the picture and is the right one: in MP4, Matroska, AVI and recordings, with AAC, AC-3, E-AC-3, DTS, TrueHD, Opus, Vorbis, FLAC, ALAC, MP3 and MP2, and whatever else FFmpeg knows, such as the ADPCM of old cameras, in its place to within 6 ms of what ffmpeg makes of it. Low-rate PCM keeps the same waveform when resampled to 48 kHz. |
| APP-34945 | Another sound track goes on at the same place. Several hundred jumps that overtake each other end with the sound of the last one. |
| APP-34946 | Without a sound server the sound goes to the sound card itself, together with the picture as in APP-34940. When the app stood still for a moment, it is together again after that. ALSA converts the sound if the default device only accepts integer PCM. |
| APP-34955 | In recordings, and in films that the server converts, the sound follows the picture at once after a jump: at 4 Mbit/s it reads 1.5 MiB at most to find its place. |
| APP-34956 | Our own Linux player plays a song, MP3 or FLAC, as it is: from the start, after a jump, to its last tone, and says when it is over. A song with a cover plays too, and so does an MP3 that doesn't say how long it is. |

### Habits

What people do without thinking about it. APP-50 to 57 are about the web client.

| ID | Behaviour |
|---|---|
| APP-50 | The browser or a password manager can fill in "Name" and "Password", also a box that doesn't have the focus. |
| APP-51 | A pasted password leaves out line ends, as in any password box. |
| APP-52 | Tabs of one browser share a sign-in. Signing out in one shows the sign-in screen in the others at once, and signing in again signs them in too. |
| APP-53 | The browser's Back does what "Back" does, on every screen and out of the player, and Forward undoes it. Jumping back several screens preserves every forward entry, even with a dialog or menu open. Browser Back leaves a full-screen film or a library with Sort open in one step. Back from a Settings form returns to Settings and preserves Forward entries. Forward closes the current form or dialog before opening its destination. "Back" in the app also goes back in the browser, so the two never disagree. |
| APP-54 | Reloading stays on the same library or page, with Back as before. In the player it leads to the film's page, which offers to resume at the last jump even if the server has yet to answer the first. |
| APP-55 | Each library and page has an address of its own, which can be kept as a bookmark. |
| APP-56 | On the web, player menus and feedback previews over a film follow the finger even past their edges. Dragging a slider still adjusts it. On a touch screen, a list follows the finger and glides on after even a short flick until it is touched again. On iPhone, posters move with their labels and progress bars. A VoiceOver page gesture stops a glide and announces a page change only when the list moves. A frame retry preserves a tap or drag. Rotation or suspension cancels it. A finger held still before lifting leaves a vertical list where it is. During a drag or glide, rows passing under the last touch stay unhighlighted. Touching a gliding list stops it on contact and never opens a title. On iOS, swipe from the left edge to go back one step or close the player. On full-page show and video details, swipe right from anywhere on the card to go back. A cancelled swipe preserves the current screen. A root screen leaves the gesture to its content. On iOS, Continue watching, the single row of recently added titles and each episode carousel follow a sideways drag and settle on whole cards. A short flick advances one card. A slow drag settles on the nearest card. The ends pull back. Continue watching and Recently added keep the open title in view when the screen width or list order changes. A single row stays a single row. Only a tap opens something: neither a swipe nor the touch that stops a gliding list does. |
| APP-57 | In the player, a tap brings the controls back. |
| APP-58 | Each sign-in field shows its label once. The first empty box has the focus when a screen that asks who you are opens. After a wrong password the password box has the focus, also on returning to a saved server. In a box, Enter goes on to an empty password, and otherwise signs in. On a button, Enter presses that button, also on the welcome screen. |
| APP-59 | After signing in you are where you wanted to be: at the page whose address you opened, or where you were when the sign-in ended. Someone else who signs in there starts at Home, and so does everyone after "Sign out". |
| APP-1220 | In the player, K does what the space bar does, and J and L what the left and right arrow keys do. A click on the film pauses it, and another goes on. Tab goes straight to the controls, skipping the film in both directions. Press ? for help, C for subtitles and 0–9 for a tenth of the film. On a short screen a finger can scroll through the shortcuts. Comma and period step between frames while paused. |
| APP-1221 | "Full screen", F, or a double click on the film fills the screen, and the same or Escape ends that. Leaving the film ends it too. A click plays or pauses the film at once, without waiting for a second one. A double click leaves the film playing, or paused, as it was. The button sits at bottom right. Escape closes an open menu first. In a player menu the first arrow moves from the current choice, even while paused. After Escape or Enter, keyboard focus returns to the button that opened the menu. |
| APP-1222 | On a touch screen, a tap while the controls are hidden only shows them, whatever is under the finger. Tapping the film again, including its margins, hides the controls and any open menu together. On iOS, the controls fade completely out of the picture and stay available to VoiceOver. Touching a hidden timeline, iOS player or feedback button only shows the controls. A second finger cannot activate a hidden control. After a tap or a cancelled touch, the next mouse, keyboard or VoiceOver action works as usual. |
| APP-1223 | The player has "Mute" and "Volume". M and the up and down arrow keys do the same. Reversing the volume wheel starts a fresh step. The next film is as loud as the last, also after closing the client, which then never starts muted. Where only the device itself sets the volume, as on an iPhone, neither is there. |
| APP-1224 | Subtitles that were on are on again when you go on with a film. Another film starts with them too, if it has any in that language. What is chosen in an episode, also none, counts for its show alone: each episode starts with the track of that name, or else one in that language. Choosing a track in another show in a second browser tab keeps this choice. If a film has none, the disabled button leaves that choice alone. Once turned off, they stay off, unless the rules for a film's start (TRACK-3) say otherwise. The server is told of track changes one after the other and before the film is left, because a Jellyfin that hears two at the same time can keep the older choice. |
| APP-1225 | The desktop, the lock screen and a headset know what plays: its name, its show, its poster, how long it is and where it is. Their buttons and the keyboard's media keys pause it, go on, move it and stop it. Without a film, Peebee isn't among the things that play. On Linux this is MPRIS, and in a browser its media session. |
| APP-1990 | Below "Can't play this" is "Try again", which goes on from where the film was. On desktop and web, a lost playback lookup or a proxy reply of 502, 503 or 504 retries automatically from the same position. When playback is blocked, a single centered “Reconnecting…” status replaces “Loading”. Playback continues silently through background retries. |
| APP-1991 | Missing rows recover automatically after a connection loss. "Try again" is for failures that require a decision. However late or in whatever order answers come, the screen ends up showing what the server has. |
| APP-1226 | A place in a film isn't lost by one wrong press. If "Mark watched" fails, Resume returns with the same time. After "Mark watched" on a film that you were in the middle of, and after "Play" where "Resume" was meant, its page says where you were, with "Undo", which brings the place back. It stays until you do something else there or leave the page. When marking a film as watched, Play takes the place of Resume and Undo takes the place of Play. |
| APP-1227 | Words are as wide as their letters need. In headings, buttons, messages and subtitles they are neither cut short nor squeezed while there is room for them. |
| APP-1228 | Names and subtitles can be in any writing that the system has a font for: Japanese, Korean, Hindi, Thai, Arabic and so on. None is drawn as empty boxes. |
| APP-1229 | The "Speed" menu offers rates from half to twice as fast, in steps of a quarter, and voices keep their pitch. ">" and "]" are a step faster, "<" and "[" a step slower. The next film goes as fast as the last, also after closing the client, and the button stands out while that isn't the usual speed. |
| APP-12200 | The screen stays on while a film plays, and may go dark again when it is paused, has ended or was left. A browser sees to that itself. |
| APP-12201 | On desktop and web, the pointer goes from the film 3 s after it last moved, as the controls do, and comes back when it moves. |
| APP-12202 | The Linux client's window opens as large as it was when it was closed. Filling the screen for a film doesn't count. Alt and the left arrow go back, and Ctrl+W closes the window, as Ctrl+Q does. In a desktop text field, Alt+Left (Option+Left on Mac) moves by word and keeps the field open. |
| APP-12203 | A library of 100,000 films opens too. A sorted film library shows its first titles without waiting for the rest, which follow as the viewer nears them or presses End. The client takes the list compressed, however long it is. Connections are used again, not opened for each request, from the first question after the start on. |
| APP-12204 | Posters are kept on the disk, so the next start fetches only what is new. The Linux client throws them away when somebody signs out. |
| APP-12205 | Previews for seeking that the server takes long to make keep nothing else waiting. When a film is left, they aren't waited for any more. |
| APP-12206 | The main button stands out on each screen. It is "Sign in", "Create account", "Add library" once a folder is chosen, or a strawberry red "Play" with white letters on a film or episode. For a film or episode already begun, "Resume" is gold, "Play" is secondary and the bar shows progress in red. Each action's words are centered and shown in full. Whole buttons move to the next line when needed. |
| APP-12208 | In "Continue watching", one press on the picture goes on playing where it was left. The name below it opens the film or series page, and beside that is how much is left ("42 min left"). The picture is named "Resume" or "Play" with the full title. Episode captions show the series and episode number once. |
| APP-12209 | "Everything" has all films and shows, A to Z, and can be sorted and filtered like a library. |
| APP-5320 | Home has one "Settings" button. It shows the signed-in user’s picture in a circle, or a profile icon when there is no picture. Home retries a failed picture on the next visit. Search is centered in the window, on its own line if needed. When "Give feedback" appears, Search and Settings stay put. "Account" shows the signed-in name, "Change password" and "Sign out". Only administrators see "Server" with "Users", "Add library" and "Plugins". Playback includes quality, audio and subtitle languages, default text subtitle size, the skip interval and automatic advance. Preference lists open at the top, keep their title visible and leave room for the keyboard focus ring. |
| APP-1750 | In a browser that refuses to store anything, as with strict settings or in some private windows, everything works until the page is closed or loaded again. Then it asks you to sign in. |
| APP-1970 | A jump in a recording from television shows the place it went to, though the file has no index to find it by. |
| APP-5160 | A film in several files (VER-7) plays them one after the other, in one go, also within a list, and a full screen stays full. Its page has a button for each later part, "Play part 2", or "Resume part 2 from 1:00" for whoever stopped in it. |
| APP-5317 | A library lists its films and shows themselves, also those in folders of folders such as `Films/Marvel/Iron (2008)`, and not the folders. That is so at a real Jellyfin too, which lists the folders unless it is asked otherwise. |
| APP-3490 | After a jump, our own player shows exactly the picture that belongs to the new time, in any kind of film. Until it comes, one from the nearest full picture before it may show, and none from anywhere else. |
| APP-3491 | Of many jumps in a hurry, the last one counts in our own player. Once a picture of it was there, none of an earlier jump comes. |
| APP-3492 | While an arrow key is held, the picture of our own player moves along, also when each jump takes longer than the key needs to come again. Once it is let go, the picture of the last place comes. |
| APP-3493 | While the film is paused, our own player begins the jump as soon as the slider is pressed, and shows it when it is let go. Until then the picture stays. Let go somewhere else, it goes there. |
| APP-3494 | While a film plays, our own player shows each of its pictures once, whole, in its turn and when it is due. |
| APP-3495 | What our own player can't show, such as a screen recording in 4:4:4, plays converted instead. The screen never just stays black. Jumps work in it, with a real Jellyfin too. The first picture comes with the first piece that the server has made, and doesn't wait for the second. The list of the pieces comes compressed, if the server can do that. Our own server is asked for it at once, without the list that only leads there. |
| APP-4730 | On iOS, opening a film or show prepares playback information and direct video for the title offered by Play or Resume at its displayed position. Update the preparation when that choice changes. Play reuses a matching reply. It waits for a pending reply only during the first 100 ms after sending the preparation request, then requests playback directly. A late reply cannot replace a stream requested for the selected tracks. Use the saved quality for preparation. Discard stale track preferences and refresh subtitles when a file changes. Home prepares one playable Continue Watching title at a time, starting with the first visible one when scrolling stops. Keep that start while the same show opens and replace it if the episode or position changes. On unmetered Wi-Fi, aim for ten seconds from the saved position for direct video (up to 24 MiB). For Jellyfin fMP4 streams that copy picture and sound, wait 300 ms before buffering about three seconds. Play skips this delay on any network. On iOS 26 or later, also buffer streams marked safe by Peebee. Buffer the saved position in the player. At original quality prefer the matching HDR stream on a compatible display, even on a cold start. Reuse a checked Jellyfin playlist in memory. On resume, request one byte of the segment at the latest position before the file header. If the range request fails or takes over 500 ms, try a plain request for up to 250 ms. Release unused server work when preparation ends. Other streams prepare only the playlist. Reuse cached direct file ranges after relaunch only for the same signed-in session and file version after the server permits playback, including a tap during preparation or a switch to cellular. Check the range and checksum before reusing a page. Keep at most 256 MiB of starts, evict the least recently used first and clear them on sign-out. Give AirPlay the original file URL. Retain the playlist across network changes. For video requiring conversion, fetch only the playlist. With IsPlayback false, the server waits for a segment request before it converts video. Keep the selected sound and quality when preparing. Resume starts with the segment at the saved position and plays as soon as the picture is ready. If playback advances for a second without a displayable picture on the phone, retry once with converted video at the same position. A second failure offers Try again. Once a film's page has been open for 300 ms, our own player gets the film ready, up to the first picture that Play will show. Nothing is seen or heard of it, the server isn't told that anything plays, and it needn't convert anything. Of a film that has to be converted, only the list of its pieces is fetched, and Play begins with the first piece. If the server refuses that by then, it is asked anew. Leaving the page ends it, also while the server keeps it waiting, and the next film plays as ever. |
| APP-5870 | The Linux app keeps the start of a film from where somebody stopped, once its page was open: what its player reads until the first picture, and about ten seconds after it. "Resume" goes on from there at once, also while the server doesn't answer for the film, and the rest follows from the server. If the file is another one by then, what was kept isn't used. At most 1 GB is kept, the oldest goes first, and all of it goes with signing out. |
| APP-5871 | While somebody is on Home, the Linux app keeps the starts of up to twelve films and episodes in "Continue watching", one after the other. Prepare visible cards first when scrolling stops. Hovering a ready card reuses its start. Resume unfinished titles at the saved position and start the next episode at the beginning. A press on one plays at once by how the server said before that it plays, and the server is asked meanwhile. If it says something else now, the film goes on that way, and if it says no, it ends, and nothing of it is shown again before the server allows it. |
| APP-3280 | A film that is taken along comes as the file that it is. It goes on after a broken line, a closed app or a power cut from the last byte that is sure to be on the disk, and fetches nothing else twice. If the server has another file by then, it starts anew, so two files are never mixed. It gets its name only when it is whole. It is only fetched if 1 GB stays free on the disk after it, and it stops when others take that room meanwhile. What the server refuses isn't asked for again. It plays from the disk, and the server isn't asked for anything. |
| APP-3283 | It can be taken along smaller too. The server makes it as for a slow line, and its pieces are put together to one file, each once and in their order. A piece that came only in part is fetched again. After a break it goes on with the first piece that isn't sure to be on the disk, and starts anew if the server makes other pieces by then. |
| APP-5872 | The starts of films on the disk take up at most 1 GB, and the oldest goes first. Each time Home is up to date, only those stay whose film is still in "Continue watching". So what somebody watched to its end or may no longer see goes from the disk too. Without an answer from the server nothing goes. |
| APP-34957 | The desktop app gets the next episode ready, its first picture and about ten seconds after it, while the one before it is still on: when the pointer moves over the film, or 3 minutes before its end. Half a minute after the controls are gone it lets go of it again, unless the end is that near. "Next episode", "Play now" and autoplay then start it at once. It is not got ready if the server would have to convert it. |
| APP-5876 | When the pointer rests for 100 ms on something that plays at once, the desktop app gets that film ready: its first picture and about ten seconds after it. That goes for "Continue watching", an episode's thumbnail and a show's "Play". A press then starts it without waiting. When the pointer leaves, the app lets go of it. The server isn't told that anything plays, and needn't convert anything. |
| APP-5875 | While a film plays, the desktop app fetches the next 60 seconds of it, so a line that fails for less goes unnoticed. It is less if the film's pictures need much memory, but at least 30 seconds. More than 112 MB it never is, so a film above about 30 Mbit/s has less too. About 500 MB for the whole app is the aim. The last 15 seconds that were watched stay too, and more if there is room. When somebody leaves the film, its memory goes back to the system. |
| APP-5873 | The Linux app opens with Home as it was when it was last seen: the libraries, what is begun, what is new and the first titles. So does a library that was open before, in the order it had. Both are there at once, also while the server is slow or away, with Jellyfin's server too. The server is asked meanwhile, and its answer takes their place. If somebody goes on with a film before that, and the server knows a newer place, the film goes there as soon as it is known. |
| APP-5874 | These lists are kept for each server and each person apart, in files that only the computer's user can read. Signing out removes them. The list of a library that somebody may no longer see goes from the disk with the server's next answer. |
| APP-3497 | When the server goes away while a film plays, our own player plays on, picture by picture, as far as the film is loaded. Then it says "Loading", and goes on by itself from there when the server is back. Meanwhile a jump to a part that is loaded shows it at once, and pause works. |
| APP-3515 | Our own player shows a film to its very last picture, and leaves out none of the last ones. |
| APP-34950 | In our own player the sound of a film is heard with its picture, to within 60 ms: after the start, a pause and a jump. While the film stands still or is muted, nothing is heard. |
| APP-34951 | Our own player plays the sound track that the server names (TRACK-2, TRACK-5), whichever it is in the file, and the server needn't convert the film for that. |
| APP-34953 | In our own player another track is heard within half a second, with its picture as in APP-34950, and the pictures go on meanwhile. |
| APP-3509 | On a line that is cut, hangs, is slow, late or refused, every jump of our own player arrives at the right picture. After a break it goes on from the byte where it was. On a good line a jump asks the server for one place in the file, whether by key or on the slider. |
| APP-3510 | A jump gets through at once while the server keeps silent about the last one. So does closing the window. |
| APP-3519 | When the server gives nothing at all while somebody waits for a film, the player asks again after 5 s, then after 10 and 20, so that a server that is only slow gets its turn too. |
| APP-3520 | Our own player doesn't fetch the fonts inside a film, which it has no use for. There can be 100 MB of them before the first picture, and a resumed film would wait for all of it. |
| APP-3511 | When the server goes away, the player goes on by itself as soon as it is back. |
| APP-3512 | When another film takes the place of the one that plays, the player opens it anew at the same place, and never mixes the two. |
| APP-3513 | When the server refuses the film (401, 403, 404), the player stops and doesn't ask again. |
| APP-3514 | A jump in a long recording (MPEG-TS), which has no index, reads only a little of the file around the place, on any server, and shows exactly the right picture. |
| APP-3516 | Our own player plays a recording (MPEG-TS) that was repacked from another file, where a note about the timing comes before the header it belongs to. Its first picture needs less than 2 MB of the file, whatever kind of sound it has. |
| APP-3517 | A recording that is still going on plays, also on a slow line, as long as it was when it was opened, and jumps in it arrive. That its file grows doesn't open it anew. |
| APP-3518 | A film that the server has to convert plays in our own player like any other: it begins and goes on where it was left, every jump shows the right picture, the sound is with it, and it ends with its last picture. The same goes for the pieces of a real Jellyfin, which don't always begin where their list says. If it breaks in the middle, it is opened anew at the same place by itself, once at each place. |
| APP-3230 | Experimental, and only when the server's own protocol is on: the quality of a film that Peebee converts follows the line. When less than 4 s are in hand and the line is too slow, the next piece may take half as much or less. It goes up again only with plenty in hand, half a minute later at the earliest, and never above what the film was opened with. Nothing is skipped or shown twice, and the sound goes on. The same in a browser, except in Safari, which plays such films by itself. |
| APP-3500 | The check of the graphics chip says for each of six kinds of film whether the processor and the chip give every picture right, and how fast. Its report has no names, addresses or paths in it. |
| APP-3501 | A chip that gets one dot in one picture wrong, or shows a picture twice, is found out, and then wouldn't be used for any film. |
| APP-3502 | A driver that doesn't start, can't do what it says, fails, crashes or hangs costs only its own line in the report. One that hung isn't asked again. |
| APP-3503 | Without its films, or with damaged ones, the check never says that a chip is right. |
| APP-3504 | Whatever goes wrong with a driver, and at whichever picture, no kind of film is called right. |
| APP-3505 | On a computer whose graphics chip can decode the film, our own player shows the chip's pictures, each at its place, also after many quick jumps. |
| APP-3506 | What the chip can't do, or fails at, the processor does from the same place on, for the rest of the film. No jump is lost, nothing is shown wrong, and a film that plays goes on with the very next picture. |
| APP-3507 | A driver that crashes or hangs costs one helper, within 2 s. The film goes on at the same place without the chip. |
| APP-3508 | A driver can't start a program, reach the network, change a file, or (on Linux kernels with Landlock) read user files outside system and graphics-driver paths, from any thread including threads started during driver initialization. |
| APP-1360 | The Linux app decodes on the graphics chip by itself, without anybody installing or choosing anything, whenever there is one that can. After a driver that crashed, hung or is missing, the processor decodes until the app is started again. |
| APP-1361 | "Video decoding" in the Linux app's Settings goes from "Automatic" to "Graphics chip" and "Processor" and round again, and counts from the next film on. With "Processor" the chip is never touched. It belongs to the device: it stays after signing out and closing. Where there is no choice, in a browser and on the iPhone, it isn't there. |
| APP-1362 | The quality menu of the Linux app's player says what decodes the film, and why if it isn't the chip. Nothing says so until that menu is opened. The technical details of a report say the same. |
| APP-8150 | On Linux, when executing the embedded decoder from memory is blocked, the app falls back to a private 0500 cache file, verifies its bytes before reuse, prunes stale copies from earlier builds, and recovers if the file is corrupted or removed during a session. |
| APP-150 | Peebee sends the web client's app with Brotli to a browser that asks for it, or gzip if preferred, or plain. If the browser can't get the app, the page says that Peebee could not start, and why, instead of staying empty. |

For a visible exact jump the Linux film helper may send a clean key picture
before the requested time, while it decodes the final picture. The key picture
uses spare room and does not settle the jump or start its sound. A hidden goal
keeps its pictures until SHOW. After the final picture the helper waits.
On a software H.264 or single-layer HEVC jump in MP4, Matroska, or MPEG-TS,
decoding may leave out unreferenced pictures well before the goal.
If one of those pictures could be the answer or follow it, the helper
repeats the jump with every picture. HEVC with temporal layers or
unverified layer information decodes every picture. A repeated seek
in a recording starts at the same byte in the file. A seek with a supplied
byte hint decodes every picture in MPEG-TS.
For slider snapping in indexed MP4 or Matroska, the closest verified key
picture within half a slider dot is the final picture. An equally close key
before the goal wins. Without a qualifying key the helper seeks exactly and
can show a preliminary key picture as it decodes.
For a visible goal, SHOW starts playback from the next picture without
seeking again. For a hidden goal the first SHOW reveals the prepared
picture and another starts playback. Following pictures come in display
order, only while a slot is free. A new goal stops them. After the last
picture the helper sends END for that run. Full-range pictures keep
their original samples and tell the screen to use the full range. The software
helper passes 8-bit planar 4:2:2 and 4:4:4 pictures to the screen
with their original luma and chroma samples.
When an AVI's first picture is later than its reported start, a jump
before that picture shows it at its actual time and marks it NEAREST.
The last delayed picture of an AVI can lack a time. If it decodes cleanly,
its duration gives it the next place after the preceding picture.
If an AVI reports a shorter duration than its decoded pictures cover,
a jump in that remaining time stays exact, and playback can continue.
The helper sends a film's quarter-turn to the screen and preserves each
decoded picture's field order, including top-first and bottom-first.

The Linux software film helper reads only through its inherited socket and
shared memory. The film socket trial checks that both threads are confined
before the first read. Once confined, the helper cannot open files, create
sockets, control other processes or create executable memory. If the kernel
cannot apply the restrictions, the helper stops without decoding.
The software video decoder uses the CPUs available to the helper, up to four
threads, which inherit the same restrictions. It goes back to one decoder
thread for a film when H.264 frame workers report damaged references on a seek.
Exact jumps still give the same whole picture and presentation time, including
around open groups and at the end of the film.

---

## How the tests see the clients

| | Web | Native |
|---|---|---|
| Runs in | Chrome, or Firefox with `BROWSER=firefox` | A virtual X11 display, with software Vulkan |
| Clicks and typing | Real browser input | Real X11 input (`xdotool`) |
| Finds controls by | The page's accessibility tree | The same tree, written to the file named by `--a11y-file` |
| Checks the picture by | Screenshot | Screenshot |

Each test film is one flat colour, so a screenshot proves which film is on screen.
The iOS simulator uses a separate copy of the test library. Before launching, check that every film
and episode has video and no audio. Serve the same silent file in the cache tests.

On a Mac, run `tools/setup.sh ios`, source `~/.peebee/env`, then run `e2e/run.sh ios` with Xcode,
Node and FFmpeg available. Use `--only SubtitleTests` for one class or `--device "iPhone 16"` for
a model. The runner keeps its own simulators booted and resets their keychain and app between runs.
It builds and boots one at a time. Two worktrees can test at once by default (`PEEBEE_IOS_WORKERS`).
Use `--exclusive` for timings. It waits for other local iOS runs and blocks new ones until it finishes.

`--a11y-file` only writes the names, roles, values and positions of controls. It can't control the
client, and never includes a password.

For the Linux player's shared film blocks, `e2e/run.sh loans` checks the protocol separately.
Sound and picture may read the same block. Each reader may borrow at most two blocks at a time,
including loans from earlier jumps. Each loan must come back once, even if another jump overtakes it.
The block must stay intact until both readers are finished. After the last jump both readers must get
their bytes. This checks message order in a small model, without playing a film.

## Not covered by these tests

- **Sound.** Tests check that the audio track is sent, not that it is heard.
- **Real graphics cards, Wayland, and hardware video decoding.** These need a real machine.
- **Browsers other than Chrome and Firefox,** and Firefox on Windows and macOS.
- **Existing Jellyfin apps.** `node e2e/apps/web.mjs` drives Jellyfin's own web client. It isn't run with every change.

## Not specified yet

Each needs its own section here before any code: photos and live TV; collections and playlists;
online metadata; image-based subtitles; choosing audio tracks and quality;
HDR; hardware transcoding; how fast the clients are; remote control;
plugins; the admin dashboard; intro skipping; parental controls; mobile, TV, macOS and
Windows clients.
