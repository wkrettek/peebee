// Measures jumps in our Linux player and in mpv, from a real press to the picture on the screen, with e2e/eye.c.
//   node perf/duel.mjs [--jumps N] [--seed N] [--who app,ours,mpv,quick] [--film NAME,...] [WHAT ...]
// WHAT: cold (the pointer comes with the press), warm (it rests on the slider for 300 ms before), near (3 s back and
// forth, which is loaded already), held (the right arrow key, 30 times a second), play (from Play to the first picture).
// `ours` is the app with its new player (#349), as long as that has to be asked for. PEEBEE_NATIVE names another build.
// `quick` is mpv when it goes to the keyframe only, as its own arrow keys do: the bar for the first picture.
// All are paused while they jump, get the film from the same server, and take turns: a block of 10, then the other.
//   first   the first picture that belongs to the new place: from its keyframe up to it
//   exact   the last one, after which nothing changes. It has to be the picture of that place, or the jump is WRONG
// It says so when another machine took time from this one meanwhile. Nothing is saved: put what you find into the pull
// request, with both films, because an easy one hides what films cost.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { apart, middle, seekPlan, seekTurns } from './duel-plan.mjs'
process.env.CLIENT = 'native'
const { Api, PASS, USER, addLibrary, finishSetup, scan, sleep, until } = await import('../e2e/lib.mjs')
const { Server } = await import('../e2e/server.mjs'), { Person } = await import('../e2e/clients.mjs'), { film, truth } = await import('../e2e/films.mjs')
const root = dirname(dirname(fileURLToPath(import.meta.url)))

const args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1] }
const jumps = +flag('--jumps', 40), who = flag('--who', 'app,mpv').split(','), films = flag('--film', 'plain.mp4,plain.mkv,plain.ts,real.mkv,real.ts').split(',')
const seed = +flag('--seed', 1) >>> 0
const ALL = ['cold', 'warm', 'near', 'held', 'play'], whats = args.length ? args : ALL; if (whats.some(w => !ALL.includes(w))) { console.error(`duel: ${args.join(' ')}? There are ${ALL.join(', ')}.`); process.exit(2) }
const randomFrom = initial => { let r = initial; return n => { r = (r + 0x6D2B79F5) >>> 0; let t = r; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) % n } }
const random = randomFrom(seed), resample = randomFrom(seed ^ 0x4a1c7f5d)

// --- the eye ---
const eye = join(root, 'build/eye')
if (!existsSync(eye) || statSync(eye).mtimeMs < statSync(join(root, 'e2e/eye.c')).mtimeMs) execFileSync('cc', ['-O2', '-o', eye, join(root, 'e2e/eye.c'), ...['xcb', 'xcb-damage', 'xcb-shm', 'xcb-xtest', 'xcb-keysyms', 'X11'].map(l => `-l${l}`)], { stdio: 'inherit' })
class Eye {
  static async open(display) {
    const e = new Eye(); e.seen = []; e.presses = []; e.kid = spawn(eye, { env: { ...process.env, DISPLAY: display }, stdio: ['pipe', 'pipe', 'inherit'] })
    createInterface({ input: e.kid.stdout }).on('line', l => { const [what, t, a, b] = l.split(' '); if (what === 'seen') e.seen.push({ t: +t, top: +a, bottom: +b }); else if (what === 'press') e.presses.push(+t); else if (what === 'ready') e.ready = true })
    await until('the eye', () => e.ready, 5000); return e
  }
  tell(...lines) { this.kid.stdin.write(lines.join('\n') + '\n') }
  /// Does something that presses once, and gives the moment of it.
  async press(...lines) { const n = this.presses.length; this.tell(...lines); await until('the press', () => this.presses.length > n, 2000); return this.presses[n] }
  /// Waits until no other picture has come for `ms`.
  async still(ms = 400, most = 15000) { const end = performance.now() + most; for (let n = -1; ;) { const now = this.seen.length; if (now === n) return; n = now; await sleep(ms); if (performance.now() > end) throw Error('the picture never stands still') } }
  close() { this.kid.kill() }
}

// --- the two players ---
class App {
  static async open(url, api, own) {
    // The new player only stands still so far.
    const a = new App(); a.stands = own; if (own) process.env.PEEBEE_OWN_PLAYER = '1'; else delete process.env.PEEBEE_OWN_PLAYER
    a.person = new Person(url); a.app = await a.person.open(); const { app } = a
    await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Films', { role: 'button' }); await app.click('Films', 'button'); await app.see('Films', { role: 'heading' }); a.eye = await Eye.open(app.display); return a
  }
  async start(film) {
    const { app, eye } = this; this.film = film; await app.click(film.name, 'button'); const b = await app.see('Play', { role: 'button' }); await sleep(800)
    eye.tell('watch 0 0 1280 720', `move ${Math.round(b.x + b.w / 2)} ${Math.round(b.y + b.h / 2)}`); await sleep(500); eye.seen.length = 0; const at = await eye.press('click')
    const first = await until('the first picture', () => eye.seen.find(s => s.top >= 0), 20000); await sleep(1500); if (!this.stands) await eye.press('key space'); await eye.still(); return first.t - at
  }
  async end() { this.eye.tell('key Escape'); await sleep(500); if (!(await this.app.find('Play', 'button'))) { this.eye.tell('key Escape'); await sleep(500) } if (await this.app.find('Back', 'button')) await this.app.click('Back', 'button'); await this.app.see('Films', { role: 'heading' }) }
  /// Goes to about `to`. Gives the press, and the place that it asked for.
  async jump(to, warm) {
    const { app, eye } = this; if (!(await app.find('Position'))) { eye.tell('move 640 300', 'move 660 310'); await app.see('Position') }
    // The knob's middle stays half its width inside.
    const b = await app.see('Position'), KNOB = 7, c = { ...b, x: b.x + KNOB, w: b.w - 2 * KNOB }, x = Math.round(c.x + c.w * to / this.film.long), y = Math.round(c.y + c.h / 2), move = `move ${x} ${y}`
    if (warm) { eye.tell(move); await sleep(300) } else { eye.tell(`move ${x + (x > 640 ? -200 : 200)} ${y - 60}`); await sleep(100) }
    const at = await eye.press(...warm ? ['click'] : [move, 'click']); return { at, to: (x - c.x) / c.w * this.film.long, loose: 0.02 }
  }
  async close() { this.eye.close(); await this.person.leave() }
}
class Mpv {
  static async open(url, api, _, quick) {
    const m = new Mpv(); m.api = api; m.quick = quick; m.dir = mkdtempSync(join(tmpdir(), 'mpv-')); m.display = `:${190 + process.pid % 50 + (quick ? 50 : 0)}`; m.x = spawn('Xvfb', [m.display, '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'], { stdio: 'ignore' }); await sleep(800)
    m.eye = await Eye.open(m.display); m.url = url; return m
  }
  /// It draws with `x11`, which is the quickest of its ways without a graphics chip.
  async start(film) {
    this.film = film; const { Id } = (await this.api.movies()).Items.find(i => i.Name === film.name), sock = join(this.dir, 'sock'); rmSync(sock, { force: true })
    this.kid = spawn('mpv', ['--no-config', '--keep-open=yes', '--no-osc', '--osd-level=0', '--geometry=1280x720+0+0', '--no-border', '--no-keepaspect-window', '--ao=null', '--hwdec=no', ...film.file.endsWith('.ts') ? ['--hr-seek-demuxer-offset=10'] : [], '--vo=x11', `--input-ipc-server=${sock}`, `${this.url}/Videos/${Id}/stream?static=true&ApiKey=${this.api.token}`], { env: { ...process.env, DISPLAY: this.display, WAYLAND_DISPLAY: '', XDG_RUNTIME_DIR: this.dir }, stdio: 'ignore' })
    this.eye.seen.length = 0; const at = performance.now(); this.eye.tell('watch 0 0 1280 720'); await until('mpv\'s first picture', () => this.eye.seen.find(s => s.top >= 0), 20000); const took = performance.now() - at
    this.sock = connect(sock); this.sock.on('data', () => {}); this.sock.on('error', () => {}); await sleep(1000); this.bind('p', 'set pause yes'); await sleep(200); this.eye.tell('move 640 360'); await this.eye.press('key p'); await this.eye.still(); return took
  }
  bind(key, what) { this.sock.write(JSON.stringify({ command: ['keybind', key, what] }) + '\n') }
  async jump(to) { this.bind('j', `seek ${to} absolute+${this.quick ? 'keyframes' : 'exact'}`); await sleep(100); return { at: await this.eye.press('key j'), to, loose: 0.05 } }
  async end() { this.sock.destroy(); if (this.kid.exitCode === null) { const gone = new Promise(r => this.kid.on('exit', r)); this.kid.kill(); await gone } await sleep(300) }
  async close() { this.kid?.kill('SIGKILL'); this.sock?.destroy(); this.eye.close(); this.x.kill(); rmSync(this.dir, { recursive: true, force: true }) }
}

// --- measuring ---
const slow = a => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.95))]
/// The place of the picture that is due at `t`: the last one that has begun.
const due = (times, t) => { let a = 0, b = times.length; while (b - a > 1) { const m = a + b >> 1; if (times[m] <= t + 0.001) a = m; else b = m } return a }
const key = (keys, n) => keys.findLast(k => k <= n) ?? 0
async function one(p, to, warm) {
  const { eye } = p, { times, keys, numbers } = truth(p.film.file), had = eye.seen.at(-1)?.top; eye.seen.length = 0
  const { at, to: asked, loose } = await p.jump(to, warm), near = (a, b) => ((a - b) % 5760 + 5760) % 5760, n = due(times, asked), from = key(keys, n), wide = Math.ceil(loose * 24) + 1
  // Whoever is there already has nothing new to show.
  const there = had !== undefined && Math.min(near(had, numbers[n]), near(numbers[n], had)) <= wide
  await until('another picture', () => eye.seen.some(s => s.t > at && s.top >= 0 && s.top !== had), there ? 1000 : 20000).catch(() => {}); await eye.still()
  const new_ = eye.seen.filter(s => s.t > at && s.top >= 0)
  const first = new_.find(s => s.top !== had && near(s.top, numbers[from]) <= n - from + wide), end = new_.at(-1), last = end && new_.find(s => s.top === end.top && (s.bottom === s.top || s.bottom < 0)), off = last ? near(last.top, numbers[n]) : NaN, shift = off > 2880 ? off - 5760 : off
  if (there && !last) return { right: true, torn: 0, asked }
  return { first: first && first.t - at, exact: last && last.t - at, off: shift, right: p.quick ? !!last && near(last.top, numbers[from]) <= n - from + wide : Math.abs(shift) <= wide, torn: eye.seen.filter(s => s.top >= 0 && s.bottom >= 0 && s.top !== s.bottom).length, asked }
}
/// The right arrow key held for 2 s from a third of the film on, 30 times a second, 10 s of film each.
async function held(p) {
  const { eye } = p, N = 60; await p.jump(p.film.long / 3); await eye.still(); eye.seen.length = 0; const n = eye.presses.length; eye.tell(`hold Right ${N} 33`); await until('all presses', () => eye.presses.length === n + N, 10000); await eye.still(600)
  const from = eye.presses[n], end = eye.presses.at(-1), whole = eye.seen.filter((s, i, a) => s.t > from && s.top >= 0 && s.top !== a[i - 1]?.top && (s.bottom === s.top || s.bottom < 0)), at = [from, ...whole.filter(s => s.t <= end).map(s => s.t), end], gaps = at.slice(1).map((t, i) => t - at[i])
  return { pictures: whole.filter(s => s.t <= end).length, gap: middle(gaps), worst: Math.max(...gaps), last: whole.length ? whole.at(-1).t - end : NaN }
}
const cpu = () => { const [, ...n] = readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).map(Number); return { stolen: n[7] ?? 0, all: n.reduce((a, b) => a + b, 0) } }

const server = await Server.fresh(), dir = mkdtempSync(join(tmpdir(), 'player-')), players = {}
try {
  const shelf = films.map(file => ({ file, name: file.replaceAll('.', ' ') }))
  for (const f of shelf) { mkdirSync(join(dir, f.name)); symlinkSync(film(f.file), join(dir, f.name, f.name + extname(f.file))) }
  await finishSetup(server.url); const api = await new Api(server.url).as('player'); await addLibrary(api, 'Films', 'movies', dir)
  await scan(api, 'the films', async () => { const i = (await api.movies()).Items; return i.length === films.length && i.every(i => i.RunTimeTicks) })
  for (const i of (await api.movies()).Items) shelf.find(f => f.name === i.Name).long = i.RunTimeTicks / 1e7
  for (const w of who) players[w] = await (w === 'mpv' || w === 'quick' ? Mpv : App).open(server.url, api, w === 'ours', w === 'quick')
  const said = []
  const report = (f, kept) => {
    for (const what of whats) for (const mine of who.filter(w => w === 'app' || w === 'ours')) for (const q of ['first', 'exact']) {
      const [a, b] = [mine, 'mpv'].map(w => kept[`${w} ${what}`] ?? [])
      const range = apart(a, b, q, resample)
      if (!range) continue
      const { from, to, count } = range
      said.push(`${' '.repeat(11)} ${mine} ${what} ${q}: ${from > 0 ? 'slower than mpv' : to < 0 ? 'faster than mpv' : 'no sure difference'}, by ${from.toFixed(0)} to ${to.toFixed(0)} ms (${count} matched seeks)`)
    }
    for (const [k, a] of Object.entries(kept)) {
      const ok = a.filter(x => x.exact !== undefined), wrong = a.filter(x => !x.right), show = q => { const v = ok.map(x => x[q]).filter(x => x !== undefined); return v.length ? `${middle(v).toFixed(0).padStart(5)} ${slow(v).toFixed(0).padStart(5)}` : '    -     -' }
      console.log(`${f.file.padEnd(11)} ${k.padEnd(9)} first ${show('first')}   exact ${show('exact')} ms   ${a.length} jumps, ${wrong.length} wrong, ${a.length - ok.length} never came, ${a.reduce((n, x) => n + x.torn, 0)} torn${wrong.length ? `   off by ${wrong.slice(0, 8).map(x => x.off).join(', ')} pictures` : ''}`)
      delete kept[k]
    }
    for (const l of said.splice(0)) console.log(l)
  }
  for (const f of shelf) {
    const kept = {}, keep = (k, x) => (kept[k] ??= []).push(x)
    for (const w of who) { const ms = await players[w].start(f); if (w === 'app' || w === 'ours') keep(`${w} play`, { first: ms, exact: ms, right: true, torn: 0 }) }
    report(f, kept)
    for (const what of whats.filter(w => w !== 'held' && w !== 'play')) {
      // 3 s have to be more than a few dots of the slider.
      if (what === 'near' && f.long > 1200) { console.log(`${f.file.padEnd(11)} near needs a film of 20 minutes at most`); continue }
      const { start, steps } = seekPlan(f.long, jumps, what, random)
      for (const w of who) {
        const x = await one(players[w], start, false); if (!x.right) console.log(`${w} ${f.file} ${what}: the starting seek did not show the expected picture: ${x.off} pictures off at ${x.asked.toFixed(2)} s`)
      }
      for (const { player, block } of seekTurns(steps, who)) {
        const before = cpu()
        for (const { to, wait } of block) {
          keep(`${player} ${what}`, await one(players[player], to, what === 'warm'))
          await sleep(wait)
        }
        const after = cpu()
        if ((after.stolen - before.stolen) / (after.all - before.all) > 0.01) console.log(`${player} ${f.file} ${what}: another machine took time from this one`)
      }
      report(f, kept)
    }
    // Past the end there is nothing to show.
    if (whats.includes('held') && f.long < 960) console.log(`${f.file.padEnd(11)} held needs a film of 16 minutes`)
    else if (whats.includes('held')) for (const w of who) { const a = []; for (let i = 0; i < 5; i++) a.push(await held(players[w])); const of = k => middle(a.map(x => x[k])).toFixed(0); console.log(`${f.file.padEnd(11)} ${w} held  ${of('pictures').padStart(3)} pictures in 2 s, one each ${of('gap')} ms, worst ${of('worst')} ms, the last one ${of('last')} ms after letting go`) }
    for (const w of who) await players[w].end()
  }
} catch (e) { console.log(e.stack.split('\n').slice(0, 4).join('\n')); process.exitCode = 1 } finally { for (const p of Object.values(players)) await p.close().catch(() => {}); await server.close(); rmSync(dir, { recursive: true, force: true }) }
process.exit()
