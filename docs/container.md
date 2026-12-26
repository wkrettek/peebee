# Running it in a container

For Docker or Podman on Linux with an Intel or AMD processor that supports [x86-64-v3](installing.md#what-you-need).
The image includes ffmpeg. Tried with Docker.

If there is no image to download yet, `tools/image.sh` builds the image `peebee:0.1.0` from this repository.

## Start it

The image below is built from the server archive when a [release](https://github.com/wkrettek/peebee/releases)
is published. For a private image, your GitHub account needs access to the package.
[Sign in to the registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#authenticating-to-the-container-registry)
on the computer that runs Docker. Pulling only needs `read:packages`.

For a local build, use `image: peebee:0.1.0` in place of the registry image below.

Put this into `compose.yaml`, with your own folders, and run `docker compose up -d`:

```yaml
services:
  peebee:
    image: ghcr.io/wkrettek/peebee:0.1.0
    network_mode: host
    user: "1000:1000"
    volumes:
      - ./data:/data
      - /srv/films:/srv/films:ro
    restart: unless-stopped
    read_only: true
    tmpfs: /tmp
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
```

Make the folder `data` yourself first: `mkdir -m 700 data`. If Docker makes it, it belongs to root, and Peebee says that
it can't write there.

Then open `http://ADDRESS-OF-THIS-COMPUTER:8096`. **Make your account right away:** until then, anyone who can reach the
server can make the first one, and that is the administrator.

- **`user`** is who owns `data`, and has to be allowed to read your films. `id` shows your numbers.
- **`network_mode: host`** lets apps at home find the server by themselves, and lets Peebee see who is at home and who
  isn't. With `ports: ["8096:8096"]` instead, apps need the address typed in. On some systems, such as Docker Desktop,
  everyone then seems to be at home, so people who may only watch from home can also watch from elsewhere.
- **`:ro`** means that Peebee can only read your films. Without it, whoever you allow to can delete them from the apps, for good.
- **If port 8096 is taken,** add `command: ["--port", "8097"]`. Other options go there too.

`docker compose logs peebee` shows what it says.

## Coming from Jellyfin

Read [Moving from Jellyfin](moving-from-jellyfin.md) first. Stop Jellyfin. Mount your films under the same names as in
Jellyfin's container, and its `/config` as well, only for the first start:

```yaml
    command: ["--jellyfin", "/jellyfin"]
    volumes:
      - ./data:/data
      - /srv/films:/media:ro
      - /path/to/jellyfin/config:/jellyfin:ro
```

Peebee has to be allowed to read that folder, so `user` should be the one that Jellyfin's files belong to. When the log
says `moved in from Jellyfin`, take `command` and the last line away again.

## Update

Change the version in `compose.yaml` and run `docker compose up -d`. Everything stays, since it is in `data`. See also
[Updating](updating.md).

## Something is wrong?

`docker compose exec peebee /opt/peebee/peebee --report` prints what helps to find it. It names no films, folders or people,
and sends nothing. If the server doesn't start: `docker compose run --rm peebee --report`. See [Installing](installing.md#something-is-wrong).
