# Working on Peebee

Peebee is a media server and two clients in Blood that speak Jellyfin's API. Several people and
agents work on it at once, each on their own machine, one GitHub issue each.

## Start

```sh
tools/setup.sh                       # add "reference" for real Jellyfin, "clients" for client work
. ~/.peebee/env
e2e/run.sh spec
```

Then read [SPEC.md](SPEC.md) for what to build, [ARCHITECTURE.md](ARCHITECTURE.md) for where it goes,
and `~/.blood/default/share/skill/SKILL.md` before writing any Blood. The language is newer than your
training: look things up with `blood guide`, `blood map --sig` and `blood show`, and don't guess.

## Taking an issue

1. Pick one that is open, labelled `ready` and has no assignee or "Taken" comment. Comment "Taken".
2. Branch from `main`: `issue-12-short-name`.
3. Change only the files the issue owns. If you need something elsewhere, comment on the issue that
   owns it. If that blocks you, make the smallest change you can and say so in the pull request.
4. Open a pull request that says `Closes #12` and lists the tests you ran and their results.
   If you stop early, push what you have and comment where you got to.
5. Once it is merged, look at the issues that were waiting for yours. If they wait for nothing else,
   change their label from `blocked` to `ready`.

## Rules

- **Behaviour comes first.** It goes in SPEC.md with a test before the code. Never change a test or a
  target to make it pass. If one is wrong, show why in the pull request: for server behaviour, that
  means what real Jellyfin does.
- **Found a Jellyfin bug?** Add a DIFF row and a test that checks both answers, then do it right.
- **Don't read or copy Jellyfin's server source.** It's GPLv2 and Peebee is GPLv3. Work from the API
  description (`/api-docs/openapi.json` on a running Jellyfin) and from how it behaves.
- **Speed is part of done.** Look for work that needn't happen before making it faster. No polling
  loops, no process where a function would do, no copy that `sendfile` avoids.
- **Never commit** tokens, real films, or anything in `build/` and `.blood/`.
- This repository uses SHA-256 object names. Clone it. Don't `git init` and copy files in, because
  that makes a SHA-1 repository that can't push here.

## Be sparing: these are small machines

- Run the tests for your own area while working: `e2e/run.sh peebee AUTH` or `e2e/run.sh web APP-20`.
  Run everything once, before the pull request.
- Our own server starts in moments. Real Jellyfin takes 10 s to start and 80 s for the full suite,
  and its result is remembered, so run it only after changing a test.
- Jellyfin's speed is already in `perf/results/jellyfin.json`. Don't measure it again unless you're on
  a different machine. Measure one stage at a time: `node perf/bench.mjs peebee start`.
- Never run a benchmark beside anything else.
- `blood test NAME` runs only what a change affects. The first build takes about a minute, later
  ones a second or two.
