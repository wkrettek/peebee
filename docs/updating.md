# Updating, and going back

If you installed Peebee as a service, run the new archive's `install.sh`: see [Installing](installing.md). Your data is in
`/var/lib/peebee` then, and `peebee` below is `sudo -u peebee /opt/peebee/peebee`.

Otherwise, stop Peebee, replace the program and its `web` folder, and start it as you did before. Your data stays where it is,
in the folder that you give with `--data`.

Some versions lay out their data in a new way. Such a version makes a copy first, in `copies` in the data folder,
and says so:

```
peebee: this version lays out its data in another way. A copy of how it was is in /srv/peebee/copies/peebee-2026-12-25T10-11-32-update.db
```

The last three of these are kept.

**Peebee also makes a copy every day** while it runs, if anything has changed, and keeps the last seven, in the same
folder. All copies hold everyone's password hashes and sign-ins, so treat them like the real one.

They are on the same disk as the database. To be safe if that breaks, have your usual backup take the `copies` folder
along. It is always complete, also while Peebee runs. The database itself may not be.

**If there is no room for the copy**, nothing is changed. Make room and start it again.

## If the new version doesn't start

`install.sh` waits until the new version answers. If it doesn't, the installer puts the old one back, starts it, and says
what went wrong. If the new one had already changed the data, the copy from before goes back too. Nothing is lost, because
nobody could use the new one yet. The database that it had changed is kept beside yours, as `replaced-` and the date.

Changing how the data is laid out can take long. The installer says so and waits. Let it finish.

**If it says that the copy could not be put back,** usually because the disk is full, Peebee is stopped, and nothing has been
thrown away. Make room, and then, with the file that it named:

```sh
sudo -u peebee /opt/peebee.old/peebee --data /var/lib/peebee --restore /var/lib/peebee/copies/peebee-2026-12-25T10-11-32-update.db
```

Then run the old version's `install.sh`.

## Going back to the version before

Later on, if you don't like the new one:


1. Stop Peebee.
2. Put the newest copy back: `peebee --data /srv/peebee --restore /srv/peebee/copies/peebee-2026-12-25T10-11-32-update.db`.
   The database that was there is kept beside it, as `replaced-` and the date.
3. Start the old version.

An old version that doesn't know `--restore`: use the new one for step 2.

What was watched since the update isn't in the copy.

## If the database is damaged or gone

Peebee doesn't start then. It says so, and which copy is the newest, with the command to put it back.

If it says that the database is **gone** and you have a drive just for it, look first whether that is mounted.

A damaged database isn't thrown away: `--restore` only moves it aside.

## Moving to another computer

Stop Peebee, copy the whole data folder, and start it there. With only a copy of the database, use `--restore` in a new
folder: users, sign-ins and what was watched are in it. Pictures that someone uploaded are not.
