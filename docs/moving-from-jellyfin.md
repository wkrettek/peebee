# Moving from Jellyfin

You stop Jellyfin and start Peebee in its place. Films, shows, users and what everyone has watched are there, and
apps stay signed in. Nothing in Jellyfin's folder is changed, so you can go back at any time.

It is tested with Jellyfin 12.4. Update Jellyfin to that first if yours is older.

## What you need

- **Jellyfin's data folder.** Often `/var/lib/jellyfin`. In a container, it is what is mounted at `/config`. It
  has `data/jellyfin.db` in it, or `data/data/jellyfin.db`.
- **To be allowed to read it.** It often belongs to the user `jellyfin`.

## Try it on a copy first

Jellyfin only has to stop while you copy.

```sh
sudo systemctl stop jellyfin
sudo cp -a /var/lib/jellyfin ~/jellyfin-copy
sudo systemctl start jellyfin
sudo chown -R "$USER" ~/jellyfin-copy
peebee --data ~/peebee-try --port 8099 --web build/web --jellyfin ~/jellyfin-copy
```

Open `http://localhost:8099` on the same computer and sign in as you do in Jellyfin. Look at a few films that you
have watched, and at one that you stopped halfway. Peebee reads your films where they are and never changes them.

When you have seen enough, stop it with Ctrl+C, and delete `~/peebee-try` and `~/jellyfin-copy`. Both have
everyone's passwords and sign-ins in them, so don't leave them lying around.

## Move

```sh
sudo systemctl stop jellyfin
peebee --data ~/peebee --public --web build/web --jellyfin /var/lib/jellyfin
```

Peebee moves to port 8096, which is Jellyfin's usual one, so apps find it at the same address. If yours had another,
add `--port` with that. `--public` lets other devices in.
From then on, start it without `--jellyfin`. If you forget, it says so and leaves it out.

**Going back:** stop Peebee and start Jellyfin. It doesn't know what was watched in Peebee.

## What the log says

| It says | What to do |
|---|---|
| `moved in from Jellyfin: 4 users, 2 libraries, ...` | Nothing. It worked, and Peebee is looking for your films. |
| `every film and episode that someone watched in Jellyfin is here` | Nothing. All that was watched has been matched. |
| `12 that someone watched in Jellyfin have not been found` | Look at the list below it. These files are gone or on a drive that isn't mounted. They get their history back when they turn up. |
| `the library Films is in /media/films, which isn't here` | The folder has another name on this computer, as is usual after a container. Add `--folder /media=/mnt/films`, once for each such folder. |
| `Jellyfin is still running, or it was killed` | Stop it. If it is stopped already, start it once more and stop it. |
| `there is no data/jellyfin.db in ...` | It is another folder. See "What you need". |
| `NAME has no password that Peebee can use` | They can't sign in yet. An administrator has to give them a new password. |

If something is wrong, Peebee doesn't start, and nothing has been begun. Try again when it is put right.

## What comes along, and what doesn't

Libraries of films and shows, users, passwords, sign-ins, settings, what was watched and when, resume points,
favourites, and limits: libraries, ages, tags, hours, playing, downloading, only from home, devices, and being
switched off.

**Films that come after the move** have no rating yet, because Peebee can't look ratings up. As in Jellyfin,
people with an age limit see them, unless you block films without a rating for them.

Jellyfin can switch someone off after a few wrong passwords. Peebee makes whoever guesses wait instead, because
otherwise a stranger could lock you out.

Not yet: music, photos and other libraries, playlists, collections, pictures and descriptions that Jellyfin looked
up, plugins, and live TV.
