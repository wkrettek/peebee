// Measures a jump in our own players: from the press on the slider to the right picture in the window.
//   CLIENT=web|native|jellyfin node perf/jump.mjs [--jumps N] [--seed N] [KIND ...]
// Keeps what it measures in perf/results, which `e2e/run.sh perf` compares with the targets, unless DRY is set.
// With PEEBEE_OWN_PLAYER=1 it is the Linux app's own new player, which only stands still so far (#349).
// With jellyfin it is real Jellyfin and its own web client, watched in the same way.
// Kinds: near (what the player holds already), direct (the file as it is), repack (its picture, in a stream),
// convert (encoded again), record (the same, from a file without an index).
// The films show which second they are in, as black and white blocks, so the first right picture can't be mistaken.
// Nothing else may run meanwhile. The first run makes the films, 4 minutes in full HD, in $JUMPS or /tmp/peebee-jumps.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.env.CLIENT ??= 'web'; const theirs = process.env.CLIENT === 'jellyfin'
if (theirs) { process.env.TARGET = 'jellyfin'; process.env.CLIENT = 'web'; process.env.PEEBEE_WEB = join(dirname(process.env.JELLYFIN), 'jellyfin-web') }
const { Api, PASS, USER, addLibrary, finishSetup, scan, sleep, until } = await import('../e2e/lib.mjs')
const { Server } = await import('../e2e/server.mjs')
const { CLIENT, Person } = await import('../e2e/clients.mjs'), NAME = theirs ? 'jellyfin' : CLIENT

const args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1] }
const jumps = +flag('--jumps', 50), LONG = 240, FPS = 24; let r = +flag('--seed', 1) >>> 0
const random = n => { r = (r + 0x6D2B79F5) >>> 0; let t = r; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) % n }

// --- the films ---
const store = process.env.JUMPS ?? join(tmpdir(), 'peebee-jumps'), ff = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a]); mkdirSync(store, { recursive: true })
const FILMS = { direct: 'mp4', repack: 'mkv', convert: 'avi', record: 'ts' }
const make = (kind, ...a) => { const f = join(store, `${kind}.${FILMS[kind]}`); if (!existsSync(f)) { const part = join(store, `part.${FILMS[kind]}`); ff(...a, part); renameSync(part, f) } return f }
{
  const clock = join(store, 'clock.raw'), b = Buffer.alloc(LONG * FPS * 10); for (let f = 0; f < LONG * FPS; f++) { const s = Math.floor(f / FPS); for (let i = 0; i < 8; i++) b[f * 10 + i] = s >> (7 - i) & 1 ? 235 : 16; b[f * 10 + 8] = 235; b[f * 10 + 9] = 16 }
  writeFileSync(clock, b)
  // Something moves and is noisy, so that it is as much work as a real film.
  const first = make('direct', '-f', 'lavfi', '-i', `testsrc2=s=1920x1080:r=${FPS}:d=${LONG},noise=alls=6:allf=t`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', '10x1', '-framerate', `${FPS}`, '-i', clock, '-f', 'lavfi', '-i', `sine=300:d=${LONG}`, '-filter_complex', '[1:v]scale=1920:240:flags=neighbor,format=yuv420p[c];[0:v][c]overlay=0:420[v]', '-map', '[v]', '-map', '2:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '8M', '-maxrate', '10M', '-bufsize', '20M', '-g', '96', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', 'faststart')
  make('repack', '-i', first, '-c:v', 'copy', '-c:a', 'ac3'); make('record', '-i', first, '-c:v', 'copy', '-c:a', 'mp2'); make('convert', '-i', first, '-c:v', 'mpeg4', '-b:v', '8M', '-g', '96', '-c:a', 'ac3')
}

// --- what is seen, and when ---
const middle = a => [...a].sort((x, y) => x - y)[a.length >> 1], slow = a => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.95))]
const second = p => p[8] - p[9] < 90 ? -1 : [0, 1, 2, 3, 4, 5, 6, 7].reduce((n, i) => n * 2 + (p[i] > (p[8] + p[9]) / 2 ? 1 : 0), 0)
/// The seconds that the window shows, as they come: `{ at, second }`, by this program's clock in ms.
const seen = []
async function watch(app) {
  if (CLIENT === 'web') {
    await app.page.exposeFunction('showed', (at, p) => { seen.push({ at, second: second(p) }) })
    // The page's own clock, moved to this program's.
    await app.page.evaluate(() => {
      let v; const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }); c.width = 10; c.height = 1
      let last = ''; const look = now => { g.drawImage(v, 0, v.videoHeight * 0.45, v.videoWidth, v.videoHeight * 0.1, 0, 0, 10, 1); const d = g.getImageData(0, 0, 10, 1).data, p = Array.from({ length: 10 }, (_, i) => d[i * 4 + 1]), k = p.map(x => x > 125 ? 1 : 0).join(''); if (k !== last) { last = k; window.showed(performance.timeOrigin + now, p) } v.requestVideoFrameCallback(look) }
      // Jellyfin's client only makes it when a film starts.
      const find = () => { v = document.querySelector('video'); if (v) v.requestVideoFrameCallback(look); else requestAnimationFrame(find) }; find()
      addEventListener('pointerup', e => { window.pressed = performance.timeOrigin + e.timeStamp }, true)
    })
    return () => {}
  }
  // The window is looked at 60 times a second.
  const kid = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'x11grab', '-framerate', '60', '-draw_mouse', '0', '-video_size', '1280x72', '-i', `${app.display}.0+0,324`, '-vf', 'scale=10:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'gray', '-flush_packets', '1', 'pipe:1'], { env: app.env, stdio: ['ignore', 'pipe', 'inherit'] })
  let rest = Buffer.alloc(0), last = null
  kid.stdout.on('data', d => { rest = Buffer.concat([rest, d]); while (rest.length >= 10) { const s = second(rest); rest = rest.subarray(10); if (s !== last) { last = s; seen.push({ at: performance.timeOrigin + performance.now(), second: s }) } } })
  return () => kid.kill()
}
/// Presses the slider so that the film goes to about `to`. Gives the time of the press.
async function jump(app, to) {
  // Jellyfin's slider is hidden until the pointer moves.
  if (theirs) { await app.page.mouse.move(300 + random(50), 300); await app.page.mouse.move(400, 320) }
  const c = theirs ? await app.page.locator('.osdPositionSlider:visible').boundingBox().then(b => ({ x: b.x, y: b.y, w: b.width, h: b.height })) : await app.see('Position'), x = c.x + c.w * to / LONG, y = c.y + c.h / 2
  if (CLIENT === 'web') { await app.page.mouse.move(x, y); await app.page.mouse.down(); await app.page.mouse.up(); return app.page.evaluate(() => window.pressed) }
  app.x11('mousemove', Math.round(x), Math.round(y)); app.x11('mousedown', 1); const at = performance.timeOrigin + performance.now(); app.x11('mouseup', 1); return at
}

/// A client with a film open and ready to play. `press` plays it.
async function open(film, api) {
  if (!theirs) {
    const person = new Person(server.url), app = await person.open()
    await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Films', { role: 'button' }); await app.click('Films', 'button'); await app.see('Films', { role: 'heading' }); await app.click(film, 'button'); await app.see('Play', { role: 'button' })
    return { app, press: () => app.click('Play', 'button'), leave: () => person.leave() }
  }
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright'), dir = mkdtempSync(join(tmpdir(), 'theirs-'))
  const ctx = await chromium.launchPersistentContext(dir, { channel: process.env.CHROME_CHANNEL ?? 'chrome', headless: true, viewport: { width: 1280, height: 720 }, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] }), page = ctx.pages()[0]
  page.setDefaultTimeout(30000); await page.goto(`${server.url}/web/`); const box = page.locator('#txtManualName'), manual = page.locator('.btnManual:visible'); await Promise.race([box.waitFor(), manual.waitFor()]); await sleep(800); if (await manual.isVisible()) await manual.click()
  await box.fill(USER); await page.locator('#txtManualPassword').fill(PASS); await page.locator('.manualLoginForm button[type=submit]').click(); await page.locator('.card:visible', { hasText: 'Films' }).first().waitFor()
  const { Id } = (await api.movies()).Items.find(i => i.Name === film); await page.goto(`${server.url}/web/#/details?id=${Id}`); const play = page.locator('.btnPlay:visible').first(); await play.waitFor(); await sleep(1500)
  return { app: { page }, press: () => play.click(), leave: async () => { await ctx.close(); rmSync(dir, { recursive: true, force: true }) } }
}

const KINDS = ['near', 'direct', 'repack', 'convert', 'record'], unknown = args.filter(a => !KINDS.includes(a)); if (unknown.length) { console.error(`jump: no kind ${unknown.join(', ')}. There are ${KINDS.join(', ')}.`); process.exit(2) }
const kinds = args.length ? args : KINDS, root = mkdtempSync(join(tmpdir(), 'jump-')), cpu = cpus()[0].model
const saved = join(dirname(fileURLToPath(import.meta.url)), `results/jump-${NAME}.json`), old = existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : { cpu, results: {} }, { results } = old
if (old.cpu !== cpu && !process.env.DRY) throw Error(`the saved results are from another machine (${old.cpu}): remove them and measure everything again, or set DRY`)
const server = await Server.fresh()
try {
  for (const k in FILMS) { mkdirSync(join(root, k)); linkSync(join(store, `${k}.${FILMS[k]}`), join(root, k, `${k}.${FILMS[k]}`)) }
  await finishSetup(server.url); const api = await new Api(server.url).as('jump'); await addLibrary(api, 'Films', 'movies', root)
  await scan(api, 'the films', async () => { const i = (await api.movies()).Items; return i.length === 4 && i.every(i => i.RunTimeTicks) })
  for (const kind of kinds) {
    const { app, press: play, leave } = await open(kind === 'near' ? 'direct' : kind, api); let stop = () => {}
    try {
      stop = await watch(app); await sleep(300); seen.length = 0; const press = performance.timeOrigin + performance.now(); await play(); await until('the first picture', () => seen.find(s => s.second === 0 || s.second === 1), 20000); const first = Math.round(seen.find(s => s.second === 0 || s.second === 1).at - press); if (!theirs) await app.see(process.env.PEEBEE_OWN_PLAYER ? 'Play' : 'Pause', { role: 'button', ms: 20000 }); await sleep(4000)
      const took = []; let now = seen.at(-1).second
      for (let n = 0; n < jumps; n++) {
        // Never to where it nearly is, because that couldn't be told apart.
        let to; do to = kind === 'near' ? now - 3 : 5 + random(LONG - 15); while (kind !== 'near' && Math.abs(to - now) < 12)
        if (kind === 'near') { await sleep(4000); to = seen.at(-1).second - 3 }
        const from = seen.length, at = await jump(app, to + 0.5)
        const hit = await until(`second ${to}`, () => seen.slice(from).find(s => s.at > at && Math.abs(s.second - to) <= 1), 20000).catch(e => { console.log(`${NAME} ${kind}: never came to ${to}: ${e.message.slice(0, 60)}; seen ${seen.slice(from).map(s => s.second).slice(0, 12).join(' ')}`); return { at: at + 20000 } })
        took.push(Math.round(hit.at - at)); now = to; await sleep(700 + random(600))
      }
      results[`${kind}_ms`] = middle(took); results[`${kind}_slow_ms`] = slow(took); if (!process.env.DRY) writeFileSync(saved, JSON.stringify({ target: NAME, cpu, results }, null, 2) + '\n')
      console.log(`${NAME} ${kind.padEnd(8)} middle ${String(middle(took)).padStart(5)} ms, one in 20 over ${String(slow(took)).padStart(5)} ms   (${Math.min(...took)} to ${Math.max(...took)}, ${took.length} jumps; ${first} ms from Play to the first picture)`)
    } catch (e) { console.log(`${NAME} ${kind}: ${e.message.slice(0, 300)}`); process.exitCode = 1 } finally { stop(); seen.length = 0; await leave() }
  }
} finally { await server.close(); rmSync(root, { recursive: true, force: true }) }
