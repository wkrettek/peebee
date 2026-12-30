# Peebee for Apple Silicon

Use macOS 15 or later. Check the archive with `shasum -a 256 -c FILE.tar.gz.sha256` before extracting it.

## Desktop app

Drag Peebee.app to Applications. The app has an ad hoc signature and no Apple notarization.
Connect to a Peebee or Jellyfin server.

## Server

Install FFmpeg for media analysis and conversion (`brew install ffmpeg`).
From the extracted server directory, run

```sh
./peebee --data "$HOME/Library/Application Support/Peebee Server" --web ./web --port 8096
```

Open http://localhost:8096 to set up the server. Stop it with Ctrl+C.
Keep the same data directory when you update.
