# Updating, and going back

If you installed Peebee as a service, run the new archive's `install.sh`: see [Installing](installing.md). Your data is in
`/var/lib/peebee` then, and `peebee` below is `sudo -u peebee /opt/peebee/peebee`.

Otherwise, stop Peebee, replace the program and its `web` folder, and start it as you did before. Your data stays where it is,
in the folder that you give with `--data`.

Some versions lay out their data in a new way. Such a version makes a copy first, in `copies` in the data folder,
and says so:

```
peebee: this version lays out its data in another way. A copy of how it was is in /srv/peebee/copies/peebee-2026-12-25T10-11-32.db
```

The last three copies are kept. They hold everyone's password hashes and sign-ins, so treat them like the real one.

**If there is no room for the copy**, nothing is changed. Make room and start it again.

## Going back to the version before

1. Stop Peebee.
2. Put the newest copy back: `peebee --data /srv/peebee --restore /srv/peebee/copies/peebee-2026-12-25T10-11-32.db`.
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
