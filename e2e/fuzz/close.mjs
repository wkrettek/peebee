// Closes the window of our own Linux app at any moment: while a film starts, plays, jumps, is paused or was just left, by
// the system's signal, by the window's cross and by its key, while the server is well, slow, silent, gone or far away, or
// the line is uneven, so that what is said later may arrive first. Whatever the server does, the app and its helpers are
// gone within LIMIT, and a server that can be reached knows where the film was left.
//   e2e/run.sh close [--for SECONDS] [--seed N] [--hands N] [--overtaking | --far]      (TARGET=jellyfin to use real Jellyfin as its server)
// --overtaking closes only right after jumps on an uneven line, --far on one that takes 180 ms each way.
// --hands is how many apps are opened and closed at the same time, so that the machine is busy. If one stays, gdb says
// where each of its threads stands, in shots/close-SEED-N.txt.
// Needs build/peebee-film (clients/film/build.sh). Without it the app would have every film converted.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
Object.assign(process.env, { CLIENT: 'native', TARGET: process.env.TARGET || 'peebee' })
const { Api, PASS, USER, addLibrary, finishSetup, scan, sleep, until } = await import('../lib.mjs')
const { Person } = await import('../clients.mjs'), { Server } = await import('../server.mjs'), { film } = await import('../films.mjs')

const overtaking = process.argv.includes('--overtaking'), far = process.argv.includes('--far'), LIMIT = 2500, root = join(import.meta.dirname, '../..')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60), hands = option('hands', 3)
if (!existsSync(join(root, 'build/peebee-film'))) { console.log('close: run clients/film/build.sh first'); process.exit(2) }
/// Each hand has its own chance, so that what one does doesn't depend on the others.
const chance = from => { let state = from; return n => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n) } }

const dir = mkdtempSync(join(tmpdir(), 'close-')); mkdirSync(join(dir, 'Swift'))
execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-stream_loop', '1', '-i', film('long.mp4'), '-map', '0', '-c', 'copy', join(dir, 'Swift', 'Swift.mp4')])
const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('hands'); await addLibrary(api, 'Films', 'movies', dir)
await scan(api, 'the film', async () => (await api.movies()).Items.filter(i => i.RunTimeTicks).length === 1); const { Id } = (await api.movies()).Items[0]

// What a window manager tells a window whose cross was clicked.
const cross = join(dir, '../', `cross-${process.pid}`); writeFileSync(`${cross}.c`, `#include <X11/Xlib.h>
#include <stdlib.h>
int main(int n, char **a) { Display *d = XOpenDisplay(0); XEvent e = {0}; e.xclient.type = ClientMessage; e.xclient.window = atol(a[1]); e.xclient.message_type = XInternAtom(d, "WM_PROTOCOLS", 0); e.xclient.format = 32; e.xclient.data.l[0] = XInternAtom(d, "WM_DELETE_WINDOW", 0); int ok = XSendEvent(d, e.xclient.window, 0, 0, &e); XSync(d, 0); return !ok; }`)
execFileSync('cc', ['-o', cross, `${cross}.c`, '-lX11'])

const times = [], ways = {}, moments = {}, lines = {}; let faults = 0, kept = 0, lost = 0
const until_ = Date.now() + seconds * 1000

async function hand(n) {
  // Everybody has an account, so that nobody moves another's place.
  const below = chance(seed + n * 7919), pick = a => a[below(a.length)], name = `hand${n}`
  await api.post('/Users/New', { Name: name, Password: PASS }); const own = await new Api(server.url).as(`own${n}`, name, PASS)
  const pairs = new Set(); let how = 'well'
  const line = net.createServer(a => {
    if (how === 'gone') return a.destroy()
    const b = net.connect(+new URL(server.url).port, '127.0.0.1'), end = () => { pairs.delete(end); a.destroy(); b.destroy() }; pairs.add(end)
    let flow = Promise.resolve(), up = Promise.resolve()
    // What was said before one side hung up still reaches the other, however late.
    for (const s of [a, b]) s.on('error', end); a.on('close', () => { up.then(() => { pairs.delete(end); b.end() }) }); b.on('close', () => { flow = flow.then(() => { if (how === 'silent') return; pairs.delete(end); a.end() }) })
    const late = how === 'far' ? 180 : below(400)
    a.on('data', d => { if (how === 'uneven' || how === 'far') up = up.then(async () => { await sleep(late); if (!b.destroyed) b.write(d) }); else if (how !== 'silent') b.write(d) }) // Heard by nobody, and never said later either.
    b.on('data', d => { flow = flow.then(async () => { if (how === 'slow') await sleep(1000); if (how === 'uneven' || how === 'far') await sleep(late); if (how !== 'silent' && !a.destroyed) a.write(d) }) })
  })
  await new Promise(r => line.listen(0, '127.0.0.1', r)); const person = new Person(`http://127.0.0.1:${line.address().port}`)
  let app = await person.open(); const film_ = async () => { try { await app.see('Play', { role: 'button', ms: 15000 }) } catch (e) { console.log(`✖ hand ${n}: no film page, but ${(await app.controls()).map(c => c.name).filter(Boolean).slice(0, 25).join(' | ')}`); await app.screenshot(join(root, 'shots', `close-${seed}-${n}.png`)); throw e } }
  await app.fill('Name', name); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.see('Sort: Name', { role: 'button' }); await app.click('Swift', 'button'); await film_()
  for (let round = 0; Date.now() < until_; round++) {
    // Somewhere in the middle, so that every place counts.
    if (round) { await own.post(`/UserItems/${Id}/UserData`, { PlaybackPositionTicks: (100 + below(250)) * 1e7, Played: false }); app = await person.open(); await app.click('Films', 'button'); await app.see('Sort: Name', { role: 'button' }); await app.click('Swift', 'button'); await film_() }
    const way = pick(['signal', 'signal', 'cross', 'key']), moment = pick(far || overtaking ? ['jumps'] : ['before', 'starts', 'starts', 'plays', 'plays', 'jumps', 'jumps', 'paused', 'left'])
    how = 'well'; const did = [moment]
    if (moment !== 'before') await app.click((await app.buttons()).find(b => b.startsWith('Resume')) ?? 'Play', 'button')
    if (moment === 'starts') await sleep(below(1200)); else if (moment !== 'before') { await app.see('Position', { ms: 15000 }); await sleep(500 + below(1500)) }
    let place = 0; const look = async () => { place = await app.position().catch(() => 0) }
    const said = how = pick(far ? ['far'] : overtaking ? ['uneven'] : ['well', 'slow', 'uneven', 'far', 'silent', 'gone']); if (how === 'gone') for (const end of [...pairs]) end(); did.push(said)
    if (moment === 'jumps') for (let i = 1 + below(5); i--;) { await app.key(pick(['right', 'right', 'left'])); await sleep(below(150)) }
    if (moment === 'paused') { await app.key('space'); await sleep(below(600)) }
    if (!['before', 'starts'].includes(moment)) { await sleep(120); await look() } // sleep: the last key has been drawn
    if (moment === 'left') { await app.key('escape'); await sleep(below(300)) }
    if (below(2)) await sleep(below(400))
    const kids = (() => { try { return execFileSync('pgrep', ['-P', `${app.proc.pid}`], { encoding: 'utf8' }).trim().split('\n').map(Number) } catch { return [] } })()
    const began = Date.now(); did.push(way)
    const over = () => app.proc.exitCode !== null || app.proc.signalCode, alive = p => { try { process.kill(p, 0); return true } catch { return false } }
    if (way === 'signal') app.proc.kill('SIGTERM'); else if (way === 'key') app.x11('key', 'ctrl+w'); else execFileSync(cross, [app.win], { env: app.env })
    while (!over() && Date.now() - began < LIMIT) await sleep(10)
    const took = Date.now() - began, fault = (what, more = '') => { faults++; console.log(`✖ hand ${n}, round ${round}: ${what} (${did.join(', ')}) ${more}`) }
    if (!over()) {
      const file = join(root, 'shots', `close-${seed}-${n}-${round}.txt`); mkdirSync(join(root, 'shots'), { recursive: true })
      const bt = spawnSync('gdb', ['-p', `${app.proc.pid}`, '-batch', '-ex', 'thread apply all bt'], { encoding: 'utf8', timeout: 30000 }); writeFileSync(file, `${bt.stdout}\n${app.log}`)
      while (!over() && Date.now() - began < 20000) await sleep(50)
      fault(over() ? `gone only after ${Date.now() - began} ms` : 'still there after 20 s', file); if (!over()) app.proc.kill('SIGKILL')
    } else if (app.proc.signalCode || app.proc.exitCode) fault(`ended with ${app.proc.signalCode ?? app.proc.exitCode}`, app.log.slice(-300))
    else times.push(took)
    await sleep(100); const left = kids.filter(alive); if (left.length) { await sleep(1000); if (left.some(alive)) fault('a helper stayed') }
    // Jellyfin remembers nothing of the first and the last twentieth.
    if (['well', 'slow', 'uneven', 'far'].includes(said) && place > 26 && place < 440) {
      let at; const right = async () => { at = (await own.state(Id)).PlaybackPositionTicks / 1e7; return at >= place - 1.5 && at < place + 4 }
      if (await until('the place', right, 3000).catch(() => false)) kept++; else { lost++; fault(`the place is lost: ${place} on the screen, ${at} at the server`) }
    }
    for (const [o, k] of [[ways, way], [moments, moment], [lines, said]]) o[k] = (o[k] ?? 0) + 1
    how = 'well'; await app.close().catch(() => {})
  }
  for (const end of [...pairs]) end(); line.close(); await person.leave()
}
console.log(`close: seed ${seed}`)
const wrong = (await Promise.allSettled(Array.from({ length: hands }, (_, n) => hand(n)))).filter(r => r.status === 'rejected'); for (const w of wrong) { faults++; console.log(`✖ ${w.reason?.stack}`) }
times.sort((a, b) => a - b); const all = o => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ')
console.log(`close: ${times.length} times gone, half within ${times[times.length >> 1]} ms, the slowest in ${times.at(-1)} ms (${all(ways)}; ${all(moments)}; server ${all(lines)}), ${kept} places kept, ${lost} lost, ${faults} faults`)
await server.stop(); for (const f of [dir, cross, `${cross}.c`]) rmSync(f, { recursive: true, force: true }); process.exit(faults ? 1 : 0)
