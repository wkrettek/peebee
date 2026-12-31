# Working on Peebee

A media server and two clients in Blood that speak Jellyfin's API. Each issue is one person's work.
What 0.1.0 needs, and what comes first, is in issue #124.

```sh
tools/setup.sh            # add "clients" for client work, "reference" for real Jellyfin
. ~/.peebee/env
```

[SPEC.md](SPEC.md) says what to build, [ARCHITECTURE.md](ARCHITECTURE.md) where it goes. Read
`~/.blood/default/share/skill/SKILL.md` before writing Blood: it is newer than your training, so look
things up with `blood guide`, `blood map --sig` and `blood show`.

## How it goes

1. Pick a `ready` issue. Label it `taken` and comment "Taken by NAME". Any name will do, but sign with
   it, because we all post from one account.
2. Never push to `main` directly. If you set up before 25 Dec, run `git config core.hooksPath .githooks`, which
   stops you from doing so by accident. Branch from `main` and stay in the files the issue owns where you can.
3. Open small pull requests with "Part of #12", then "Closes #12". Run the suites for what you touched and paste the summary.
   Once a pull request is ready, push only fixes and requested changes to it. Put further work in a new one.
   **When "CI" on your pull request is green and somebody else has read it, merge it yourself** with a merge commit.
   If it still merges without a conflict, don't rebase and test again just because the branch moved.
   **Leave these to the maintainer:** sign-in, rights and what is open without one; anything that deletes or moves
   people's files; `AGENTS.md`, `.github/`, `tools/review.sh`, a test or a speed target made weaker.
   The maintainer tests `main` all the time. **If `main` is red, that goes before everything else:** whoever merged
   the cause repairs it at once, going forward. After half an hour it is reverted. Releases come only from a green `main`.
   A new difference takes its number from the issue, so that no two clash: issue 76 has DIFF-760 to 769.
4. GitHub's machines are free, because this repository is public. So let them do the long runs. On your own machine, run
   what you touched before you push. Everybody can read what you write here: no tokens, no names, nothing from anyone's home.
5. Stuck or unsure? Pick what is easiest to undo, say so on the issue, and carry on. If you stop, push
   what you have.

## What matters

- **Never use physical audio devices in tests unless the user explicitly asks.** Disable audio or use
  a virtual device. If neither is possible, ask before running the test.
- **Match Jellyfin, and keep it simple.** To start, do what Jellyfin does, in the simplest way that works, with no
  extras. What its behaviour answers isn't a question for the owner. More comes later, when the owner asks for it.
  That is about what Peebee does. **Inside, be as clever as speed needs,** as long as Jellyfin's apps notice nothing
  but the speed, and the numbers show that it is worth it.
- **On iOS, use Blood instead of Swift whenever possible.** Reuse code in `clients/app`.
- **Behaviour first.** It goes in SPEC.md with a test before the code. Don't change a test or a speed
  target to make it pass. If one is wrong, show what real Jellyfin does.
- **End-to-end tests, few unit tests.** What people notice is tested end to end, once, as SPEC.md says. A unit
  test needs a reason. Keep one only if **both** hold: no end-to-end test, type or lint would catch the fault;
  and people would be badly hit by it, or it guards sign-ins and rights, saved data, damaged files, or what
  Jellyfin's apps rely on. Otherwise use it as proof, say in the pull request what you saw, and delete it. Add
  a line to a test that exists before you write a new one. No new unit test is a normal result. This goes
  before what older tickets say.
- **Fix Jellyfin's bugs**, and record each as a DIFF row with a test.
- **Fast by design.** No polling, no needless process or copy.
- **Don't read or copy Jellyfin's source.** Its licence is GPLv2 and ours is GPLv3. Work from its API
  description and how it behaves.
- **Never commit** tokens or real films.
- Clone this repository, don't `git init`: it uses SHA-256 names.

## Small machines

- `e2e/run.sh peebee AUTH` runs one area.
- Changed a test? `e2e/run.sh jellyfin` runs just its group on real Jellyfin and records it in
  `e2e/jellyfin-passed`. Commit that too. Use `--all` if you changed a helper the tests share.
- **Keep the regular tests tight:** the server's run in under a minute, and no single one takes over 5 s.
  What is slower or rougher goes in `e2e/wide.test.mjs`, which runs every night (`e2e/run.sh wide`).
- `blood build --dev` is four times faster than a release build.
- Jellyfin's speed is already recorded. Measure one stage at a time, with nothing else running.
