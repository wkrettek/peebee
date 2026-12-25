# What Peebee protects against, and what not

For whoever runs a server, and for whoever changes one. The rules are in [SPEC.md](SPEC.md), each with a
test. This says what they add up to.

**Found a hole?** Report it to the owner in private, not in an issue.

## What it protects against

| From | What holds |
|---|---|
| **Strangers who can reach the server** | Without a sign-in there are only posters, whose IDs can't be guessed (DIFF-13), the web client's files, and what apps ask before signing in, which names nobody (USER-7). `e2e/access.mjs` says who may make each call, and AUTH-11 tries them all. |
| **Guessing passwords** | Each wrong one makes the next wait longer, and the owner still gets in (AUTH-9, DIFF-29). It takes as long to refuse an unknown name (DIFF-6). |
| **Other users** | They can't see or change what someone else watched, not even as an administrator (USER-4, DIFF-16). Only administrators learn the server's folders and users (DIFF-7, DIFF-8). |
| **Other web sites, in a user's browser** | The sign-in is never in a cookie, so another site can't use it. While a server is being set up, only its own page can do that (DIFF-1182). |
| **Files from strangers** | Names are never run, or read as SQL (LIB-19, BROWSE-7). A film can't be a list of other files (DIFF-1183). Damaged ones don't stop the server (HARD-6). |
| **Other accounts on the same computer** | They can't read the database (DIFF-1184), nor find a sign-in in the log or in a program's arguments (AUTH-12). |

## What it doesn't

- **Someone listening on the network.** Peebee speaks plain HTTP. Outside your home, put Caddy or nginx with
  HTTPS in front, and pass on `Host`: `proxy_set_header Host $host;` in nginx. Without it, setup in a browser
  is refused.
- **The first minutes.** Until setup is finished, anyone who can reach the server can finish it. A site that
  makes its own name lead to your server (DNS rebinding) can too. So finish setup right after installing, and
  before the server can be reached from outside.
- **An address with a sign-in in it.** Players can't send a header, so the addresses of films, streams and
  subtitles have the whole sign-in in `ApiKey`. Peebee doesn't log them, but a proxy in front might. Don't pass
  such an address on. Signing out on that device ends it. A new password only ends those of your other devices.
- **Sign-ins that are never used again.** They don't run out by themselves.
- **Administrators.** They can look through every folder that the server's user can read. Give that user no
  more than it needs, and don't run it as root.
- **Holes in ffmpeg.** It reads the films, as the same user as the server and without a cage around it. Keep it
  up to date.
- **Links in a library.** They are followed, because people link their drives. Whoever can make links there
  can show any film that the server's user can read.
- **Who is at home.** Someone can be limited to that, but the server only sees addresses. A proxy that doesn't
  write `X-Forwarded-For`, or a container whose network hides where a call comes from, makes everyone look at home.
- **Posters.** Whoever knows a poster's address can see it, whatever their limits.

## For whoever changes the server

- A new call needs a row in `e2e/access.mjs`.
- Whatever opens a film with ffmpeg passes `-format_whitelist` and puts `file:` before the path.
- Nothing goes through a shell, and SQL gets its values apart from its text.
- No sign-in or password in a program's arguments, or in what is printed.
