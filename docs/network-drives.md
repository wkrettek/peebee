# Films on a NAS or another network drive

Mount the drive as usual and choose its folder as a library. Peebee needs nothing else.

- **When the drive stops answering**, films from it wait. If it comes back within a minute, they go on where they
  were. Everything on other drives plays as always.
- **New films show up within an hour**, because a network drive doesn't tell when another computer changes it. To see
  them at once, have the library scanned.
- **Drives that are only mounted when needed** (`autofs`, or `x-systemd.automount` in `/etc/fstab`) work too. The first
  film takes as long to start as the drive takes to be mounted.
- **`mergerfs` and other drives made by a program**, such as `sshfs` or `rclone`, are treated like a network drive, even
  if all the disks are in the same computer. Nobody watching will notice. With a hundred people at the same time it
  takes more of the processor than a plain disk: in our tests, about twice as much as before, and up to 64 MB of memory.
  If your films are on one disk, choose its own folder instead.
