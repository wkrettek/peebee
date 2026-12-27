// Impatient hands on our own Linux player: arrows, the slider, pause, full screen, another size of the window, out and in
// again, another film, all in a hurry. The pictures carry their number (films.mjs). Whenever the hands rest, the picture
// has to be the one of the time that the app shows, a hand on the slider has to have got where it pointed, and whoever
// comes back finds the film where it was left.
//   e2e/run.sh hasty [--for SECONDS] [--seed N] [--visits N] [--line]      (TARGET=jellyfin to use real Jellyfin as its server)
// With --line the line to the server is bad while the hands are busy: slow, stalling, cut, or gone for some seconds. Now and then
// the computer sleeps for a while, or the server starts again. All is good again when the hands rest, and then everything has to be as said, without a reload.
// With --visits somebody only opens and leaves films, N times, some of them before the first picture. Afterwards the app
// needs no more memory, files and threads than after the fiftieth.
// Needs build/peebee-film (clients/film/build.sh). Without it the app would have every film converted, and play none.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
Object.assign(process.env, { CLIENT: 'native', TARGET: process.env.TARGET || 'peebee' })
const { Api, PASS, USER, addLibrary, finishSetup, scan, sleep, until } = await import('../lib.mjs')
const { Person } = await import('../clients.mjs'), { Server } = await import('../server.mjs'), { film } = await import('../films.mjs')

const { badLine } = await import('./bad-line.mjs')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60), visits = option('visits', 0); let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)]
if (!existsSync(join(import.meta.dirname, '../../build/peebee-film'))) { console.log('hasty: run clients/film/build.sh first'); process.exit(2) }

// The last one is converted by the server, and then a place that nobody asked for before may take seconds. Eight minutes each: a film under five isn't offered to be resumed. The numbers begin anew after four.
const TITLES = { Swift: 'mp4', Heron: 'mkv', Tern: 'ts', Finch: 'webm', Wren: 'wmv' }, LONG = 480, ROUND = 240, dir = mkdtempSync(join(tmpdir(), 'hasty-'))
for (const [t, kind] of Object.entries(TITLES)) { mkdirSync(join(dir, t)); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-stream_loop', '1', '-i', film(['webm', 'wmv'].includes(kind) ? `long.${kind}` : 'long.mp4'), '-map', '0', '-c', 'copy', join(dir, t, `${t}.${kind}`)]) }
const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('hands'); await addLibrary(api, 'Films', 'movies', dir)
await scan(api, 'the films', async () => (await api.movies()).Items.filter(i => i.RunTimeTicks).length === Object.keys(TITLES).length)
const wants = process.argv.includes('--line'), did = [], line = wants && await badLine({ server, app: () => app, below, pick, did })
const person = new Person(line ? line.url : server.url), app = await person.open(); await app.manage()
await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.see('Sort: Name', { role: 'button' }); await app.see('Swift', { role: 'button' })

/// Which second the picture on the screen belongs to, in its round, or -1 if there is no whole one.
const picture = async () => {
  const { width: W, height: H } = await app.size(), gray = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'x11grab', '-draw_mouse', '0', '-video_size', `${W}x${H}`, '-i', `${app.display}.0+0,0`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { env: app.env, maxBuffer: 1 << 26 })
  const w = Math.min(W, H * 16 / 9), h = w * 9 / 16, read = at => {
    const y = Math.round((H - h) / 2 + h * at), dots = Array.from({ length: 20 }, (_, i) => gray[y * W + Math.round((W - w) / 2 + (i + .5) * w / 20)])
    // The controls lay a shade over it.
    if (dots.some(d => d > 70 && d < 150) || dots[0] < 128 || dots[1] > 128) return -1
    const bits = dots.slice(2, 18).map(d => +(d > 128)); let n = 0, last = 0, check = 0; bits.forEach((b, i) => { last ^= b; n = n * 2 + last; check ^= b << (i & 1) })
    return (check & 1) === +(dots[18] > 128) && check >> 1 === +(dots[19] > 128) ? n : -1
  }
  // The controls may lie over the lower band.
  const n = read(.18); return n < 0 ? -1 : n / 24
}
const apart = (a, b) => { const d = Math.abs(a - b) % ROUND; return Math.min(d, ROUND - d) }
const helpers = () => { try { return execFileSync('pgrep', ['-P', `${app.proc.pid}`, '-f', 'peebee-film'], { encoding: 'utf8' }).trim().split('\n').length } catch { return 0 } }
let again = 0, faults = 0, presses = 0, looks = 0, aims = 0, returns = 0, ends = 0, slowest = 0
const fault = (what, more = {}) => { faults++; console.log(`✖ ${showing}: ${what} ${JSON.stringify(more)}\n  after ${did.slice(-20).join(', ')}`) }
/// Where the film was when the app last showed it. A film gives its page back at its end, and nowhere else.
let place = 0
const watch = async () => { try { place = await app.position() } catch {} }
const over = async () => {
  if (await app.find('Position') || !await app.find('Play', 'button')) return false
  ends++; did.push(`(over, last seen at ${place})`); // The time was perhaps read just before a drag to the end took effect.
  const to = latest && Date.now() - latest.when < 5000 ? latest.to : 0; if (Math.max(place, to) < LONG - 25) fault('the film is over too early', { place, to }); return true
}
const stir = () => app.x11('mousemove', '--window', app.win, 300, 200 + below(50))
const window_ = async () => { if (await app.full()) { await app.key('Escape'); await until('a window', async () => !await app.full(), 4000) } }
let showing = 'Swift'
const choose = () => app.click(showing = pick(Object.keys(TITLES)), 'button'), patience = usual => TITLES[showing] === 'wmv' ? 25000 : line ? Math.max(usual, 15000) : usual
const start = async () => { place = 0; const b = await app.buttons(), r = b.find(x => x.startsWith('Resume')); await app.click(r ?? 'Play', 'button'); await app.see('Position', { ms: 15000 }); return r }
// Whoever drags to the end is on the page already, and Escape would leave that too.
const leave = async () => { await window_(); if (!await over()) await app.key('Escape'); await app.gone('Position', 5000); await until('the helper to end', () => helpers() === 0, 1500); await sleep(400) } // sleep: the page learns where the film was left
/// Where the slider was let go, in seconds, and when, until something else is pressed.
let aimed, latest
const slider = async drag => {
  stir(); const c = await app.find('Position'); if (!c) return
  // The knob's middle stays half its width inside.
  const at = () => ({ x: Math.round(c.x + 7 + (c.w - 14) * next()), y: c.y + c.h / 2 }), last = at()
  // In the window, which has a title bar above it here.
  const to = p => app.x11('mousemove', '--window', app.win, p.x, Math.round(p.y))
  if (drag) { to(at()); app.x11('mousedown', 1); for (const p of [at(), at(), last]) { to(p); await sleep(below(60)) } app.x11('mouseup', 1) } else await app.clickAt(last.x, last.y) // sleep: a hand
  aimed = { to: (last.x - c.x - 7) / (c.w - 14) * LONG, when: Date.now() }; latest = aimed
}
/// Whoever sees that something went wrong presses what is offered.
const tryAgain = async () => { for (let k = 0; k < 3 && await app.find('Try again', 'button'); k++) { did.push('try again'); again++; await app.click('Try again', 'button'); await sleep(1500) } } // sleep: it tries
const HANDS = {
  Right: () => app.key('Right'), Left: () => app.key('Left'), pause: () => app.key('space'), start: () => app.key('Home'), end: () => app.key('End'), 'full screen': async () => { await app.key('f'); await sleep(400) }, // sleep: the window grows
  slider: () => slider(false), drag: () => slider(true), size: async () => { if (!await app.full()) await app.resize(pick([900, 1100, 1280]), pick([600, 720, 800])) },
  'out and in': async () => { await leave(); await start() },
  'another film': async () => { await leave(); await app.click('Back', 'button'); await choose(); await app.see('Play', { role: 'button' }); await start() },
  /// Looks up something else for a moment, and comes back. Whoever leaves before the first picture hasn't been there, and keeps the old place.
  'come back': async () => {
    await window_(); if (line) await tryAgain(); stir(); await sleep(900); await until('a picture', async () => await picture() >= 0 || await over(), patience(5000)); await watch(); if (await over()) { await start(); return } const was = await app.position(); await leave(); await sleep(300); const resumed = await start(); returns++ // sleep: the last jump arrives
    // Jellyfin's rule: from 5 to 90 percent.
    if (!resumed) { if (was > LONG * .06 && was < LONG * .88) fault('no Resume', { was }); return }
    // The last keyframe may show first.
    let now = -1; if (!await until('the picture', async () => (now = await picture()) >= 0 && apart(now, was + 1) <= 4, patience(3000)).catch(() => 0)) fault('it resumes elsewhere', { was, now })
  }
}
/// What the app takes at the moment.
const takes = () => { const of = `/proc/${app.proc.pid}`, status = readFileSync(`${of}/status`, 'utf8'); return { memory: Math.round(+/VmRSS:\s+(\d+)/.exec(status)[1] / 1024), files: readdirSync(`${of}/fd`).length, threads: +/Threads:\s+(\d+)/.exec(status)[1] } }
const visit = async () => {
  const quick = below(4) === 0; await choose(); await app.see('Play', { role: 'button' }); await start()
  if (!quick) { await until('a picture', async () => await picture() >= 0, patience(8000)); if (helpers() !== 1) fault(`${helpers()} helpers`); if (below(2)) await app.key('Right') }
  await leave(); await app.click('Back', 'button'); await app.see('Swift', { role: 'button' })
}
const OFTEN = ['Right', 'Left', 'Right', 'Left', 'slider', 'slider', 'drag', 'pause', ...Object.keys(HANDS)]
console.log(`hasty: seed ${seed}`)
try {
  if (visits) {
    let fiftieth; for (let n = 1; n <= visits && !faults; n++) { did.push(`visit ${n}`); await visit(); await app.check(); if (n === 50) fiftieth = takes(); if (n % 100 === 0) console.log(`  after ${n} visits: ${JSON.stringify(takes())}`) }
    await sleep(1000); const now = takes(); presses = visits // sleep: the last threads end
    if (!faults && fiftieth && (now.memory > fiftieth.memory + 30 || now.files > fiftieth.files + 2 || now.threads > fiftieth.threads + 2)) fault('the app keeps something of each film', { fiftieth, now }); else console.log(`  after the fiftieth ${JSON.stringify(fiftieth)}, at the end ${JSON.stringify(now)}`)
  } else { await app.click('Swift', 'button'); await app.see('Play', { role: 'button' }); await start() }
  const until_ = Date.now() + seconds * 1000
  while (!visits && Date.now() < until_ && faults < 5) {
    for (let n = 1 + below(7); n > 0; n--) { const what = pick(OFTEN); if (line) { if (['come back', 'another film', 'out and in'].includes(what)) line.good(); else if (!below(3)) await line.trouble() } did.push(what); presses++; aimed = undefined; await HANDS[what](); stir(); await watch(); if (below(3)) await sleep(below(140)) } // sleep: hands
    if (line) { if (below(2)) await sleep(below(5000)); line.good(); await sleep(300); await tryAgain() } // sleep: trouble lasts
    await app.check(); let at = -1, shown = -1; const from = Date.now()
    stir(); await sleep(100) // sleep: the controls come
    if (await over()) await start()
    const right = await until('the right picture', async () => { at = await app.position(); shown = await picture(); return shown >= 0 && apart(shown, at + .5) < 1.6 }, patience(5000)).then(() => true, () => false)
    // It may have played on since.
    if (aimed && right) { const since = at - aimed.to; aims++; if (since < -2 || since > (Date.now() - aimed.when) / 1000 + 1) fault('the slider went elsewhere', { to: Math.round(aimed.to), at }) }
    looks++; if (TITLES[showing] !== 'wmv') slowest = Math.max(slowest, Date.now() - from); if (!right) fault('the picture is not the place', { at, shown }); if (helpers() !== 1) fault(`${helpers()} helpers`, { page: (await app.buttons()).slice(0, 6) })
  }
} catch (e) { const page = await app.text().catch(() => []); fault(e.message.split('\n')[0], { page: page.slice(0, 12), full: await app.full().catch(() => 0) }) }
try { const { memory, files } = takes(); console.log(`hasty: ${presses} presses, ${looks} looks, ${aims} of them after the slider, ${returns} returns, ${ends} endings,${line ? ` trouble: ${line.said()}, tried again ${again} times,` : ''} settled within ${slowest} ms if not converted, ${memory} MB, ${files} open files: ${faults ? `${faults} faults, seed ${seed}` : 'no fault'}`) } catch { console.log(`hasty: the app is gone, seed ${seed}`); faults++ }
await person.leave().catch(e => { faults++; console.log(e.message.split('\n')[0]) }); if (line) line.close(); await server.close(); rmSync(dir, { recursive: true, force: true }); process.exit(faults ? 1 : 0)
