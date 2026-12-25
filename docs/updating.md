# Updating, and going back

Stop Peebee, replace the program and its `web` folder, and start it as you did before. Your data stays where it is,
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
2. In the data folder, move `peebee.db`, `peebee.db-wal` and `peebee.db-shm` somewhere else. The last two aren't
   always there.
3. Copy the newest file from `copies` to `peebee.db`. If there is one of the same name that ends in `-wal`, copy
   that to `peebee.db-wal`.
4. Start the old version.

What was watched since the update isn't in the copy.
