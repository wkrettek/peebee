# Moving from Jellyfin

You stop Jellyfin and start Peebee in its place. Films, shows, users and what everyone has watched are there, and
apps stay signed in. Nothing in Jellyfin's folder is changed, so you can go back at any time.

It is tested with Jellyfin 12.4. Update Jellyfin to that first if yours is older.

## What you need

- **Jellyfin's data folder.** Often `/var/lib/jellyfin`. In a container, it is what is mounted at `/config`. It
  has `data/jellyfin.db` in it, or `data/data/jellyfin.db`.
- **The archive with Peebee,** unpacked: see [Installing](installing.md). The commands below run in its folder.

## Try it on a copy first

Jellyfin only has to stop while you copy.

```sh
sudo systemctl stop jellyfin
sudo cp -a /var/lib/jellyfin ~/jellyfin-copy
sudo systemctl start jellyfin
sudo chown -R "$USER" ~/jellyfin-copy
./peebee --data ~/peebee-try --port 8099 --web web --jellyfin ~/jellyfin-copy
```

Open `http://localhost:8099` on the same computer and sign in as you do in Jellyfin. Look at a few films that you
have watched, and at one that you stopped halfway. Peebee reads your films where they are and never changes them.

When you have seen enough, stop it with Ctrl+C, and delete `~/peebee-try` and `~/jellyfin-copy`. Both have
everyone's passwords and sign-ins in them, so don't leave them lying around.

## Move

```sh
sudo systemctl disable --now jellyfin
sudo ./install.sh --public --jellyfin /var/lib/jellyfin
```

That installs Peebee as a service and takes everything over. `disable` keeps Jellyfin from starting again with the
computer. If yours runs in a container, stop that instead, and give the folder that is mounted at `/config`.

- **If a folder has another name here** than Jellyfin knew it by, as is usual after a container, add for example
  `--folder /media=/mnt/films`, once for each.
- **If the check fails,** Peebee explains why. Nothing was moved. Put it right and run the same command again.
- **Peebee runs as a user of its own,** `peebee`. If a folder of films is closed to others, it joins the group that the
  folder belongs to, but only if `jellyfin` is in it, and never one with more power, such as `docker`. The installer says
  so. If a folder still stays closed, it says which, and whose it is.

Peebee moves to port 8096, which is Jellyfin's usual one, so apps find it at the same address. If yours had another,
put `--port` with that into `/etc/peebee.conf`.

**Without the installer:** `./peebee --data ~/peebee --public --web web --jellyfin /var/lib/jellyfin`, as someone who may
read that folder. From then on, start it without `--jellyfin`. If you forget, it says so and leaves it out.

## Check the move

Open an app that was signed in before you stopped Jellyfin. Use the same server address, including the port.
Pick a film you had stopped halfway and check the time on Resume. If several people use the server, check
another account too. The same film should start where each person left it.

The web app comes from the server at `/web/`. If you switch web apps at the same time as the server, the new
app may ask you to sign in. A separately hosted web app can keep its sign-in when you change only the server.

## Going back

Run `sudo systemctl disable --now peebee`, then `sudo systemctl enable --now jellyfin`. Open the original
server address again. Jellyfin still has the resume points it had when you stopped it. What you watched in
Peebee stays in Peebee's data folder. The two servers don't keep their histories in sync.

## What the log says

`journalctl -u peebee` shows it. The installer shows the first lines too.

| It says | What to do |
|---|---|
| `moved in from Jellyfin: 4 users, 2 libraries, ...` | Nothing. It worked, and Peebee is looking for your films. |
| `every film and episode that someone watched in Jellyfin is here` | Nothing. All that was watched has been matched. |
| `12 that someone watched in Jellyfin have not been found` | Look at the list below it. These files are gone or on a drive that isn't mounted. They get their history back when they turn up. |
| `the library Films is in /media/films, which isn't here` | The folder has another name on this computer, as is usual after a container. Add `--folder /media=/mnt/films`, once for each such folder. If the folder is gone for good, take it out of the library in Jellyfin first. |
| `Jellyfin is still running, or it was killed` | Stop it. If it is stopped already, start it once more and stop it. |
| `there is no data/jellyfin.db in ...` | It is another folder. See "What you need". |
| `NAME has no password that Peebee can use` | They can't sign in yet. An administrator has to give them a new password. |
| `Jellyfin's database can't be read` | Your Jellyfin is older than 12. Update it, start it once, stop it, and run the same command again. |

If the check fails, Peebee stops before moving anything. Try again when it is put right.

## What comes along, and what doesn't

Film, show, mixed and music libraries come along, even if you left the library type blank in Jellyfin.
So do users, passwords, sign-ins, settings, what was watched and when, resume points,
favourites, and limits: libraries, ages, tags, hours, playing, downloading, only from home, devices, and being
switched off.

Films, shows and episodes keep their titles, years, dates, ratings, descriptions, cast, genres and studios
from Jellyfin. Peebee copies primary pictures
from Jellyfin's standard `metadata/library` folder. Keep that folder with the database when you try the move
on a copy. A film's own NFO file and pictures beside your media take precedence.

**Films that come after the move** have no rating yet, because Peebee can't look ratings up. As in Jellyfin,
people with an age limit see them, unless you block films without a rating for them.

Jellyfin can switch someone off after a few wrong passwords. Peebee makes whoever guesses wait instead, because
otherwise a stranger could lock you out.

Not yet: photos and other libraries, and live TV. Jellyfin's plugins are programs for .NET and don't run in Peebee, which has [its own](plugins.md).
Other Jellyfin pictures, plugins and live TV stay behind.
