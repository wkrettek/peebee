// Impatient hands on shows, on our own Linux app: somebody opens an episode from Home or from the show's page, jumps about, leaves
// anywhere or lets it end, and goes on. The next episode has to come by itself and the one before be marked, whoever comes back
// finds the picture where it was left, and "Continue watching" on Home has just what the server says, in its order.
//   e2e/run.sh shows [--for SECONDS] [--seed N] [--line]      (TARGET=jellyfin to use real Jellyfin as its server)
// With --line the line to the server is bad meanwhile (bad-line.mjs), also at the moment when somebody leaves.
import { execFileSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
Object.assign(process.env, { CLIENT: 'native', TARGET: process.env.TARGET || 'peebee' })
const { Api, PASS, USER, addLibrary, finishSetup, scan, sleep, until } = await import('../lib.mjs')
const { Person } = await import('../clients.mjs'), { Server } = await import('../server.mjs'), { film } = await import('../films.mjs'), { badLine } = await import('./bad-line.mjs')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }, seed = option('seed', Date.now() % 1e9), seconds = option('for', 60)
const dir = mkdtempSync(join(tmpdir(), 'shows-')), src = join(dir, 'src.mp4'), tv = join(dir, 'tv')
execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-stream_loop', '1', '-i', film('long.mp4'), '-map', '0', '-c', 'copy', src])
for (const s of ['Alder', 'Birch']) for (const n of [1, 2]) for (const e of [1, 2, 3]) { const d = join(tv, s, `Season ${n}`); mkdirSync(d, { recursive: true }); linkSync(src, join(d, `${s} S0${n}E0${e}.mp4`)) }
const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('hands'); await addLibrary(api, 'Series', 'tvshows', tv)
await scan(api, 'the episodes', async () => (await api.items('recursive=true&includeItemTypes=Episode')).Items.filter(i => i.RunTimeTicks).length === 12)
const eps = (await api.items('recursive=true&includeItemTypes=Episode')).Items

let r = seed | 0; const next = () => { r = r + 0x6d2b79f5 | 0; let t = Math.imul(r ^ r >>> 15, 1 | r); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }, below = n => Math.floor(next() * n), pick = a => a[below(a.length)]
const did = [], line = process.argv.includes('--line') && await badLine({ server, app: () => app, below, pick, did })
const person = new Person(line ? line.url : server.url), app = await person.open(); await app.manage(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Series', { role: 'button' })
const LONG = 480, order = n => ['Alder', 'Birch'].flatMap(s => [1, 2].flatMap(a => [1, 2, 3].map(e => `${s} S0${a}E0${e}`))).indexOf(n), names = eps.map(e => e.Name).sort(), id = Object.fromEntries(eps.map(e => [e.Name, e.Id]))
const follow = n => { const k = order(n); return k % 6 === 5 ? undefined : names[k + 1] }
const state = async n => { const d = await api.state(id[n]); return { at: d.PlaybackPositionTicks / 1e7, played: d.Played } }
const now = async () => (await api.get('/Sessions')).json.map(s => s.NowPlayingItem?.Name).find(Boolean)
const picture = async () => { const { width: W, height: H } = await app.size(), gray = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'x11grab', '-draw_mouse', '0', '-video_size', `${W}x${H}`, '-i', `${app.display}.0+0,0`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 26 }), w = Math.min(W, H * 16 / 9), h = w * 9 / 16, y = Math.round((H - h) / 2 + h * .18), d = Array.from({ length: 20 }, (_, i) => gray[y * W + Math.round((W - w) / 2 + (i + .5) * w / 20)]); if (d.some(x => x > 70 && x < 185) || d[0] < 128 || d[1] > 128) return -1; let n = 0, last = 0; d.slice(2, 18).forEach(x => { last ^= +(x > 128); n = n * 2 + last }); return n / 24 }
let faults = 0, again = 0, plays = 0, follows = 0, homes = 0, resumes = 0, slowHome = 0; const fault = (what, more = {}) => { faults++; console.log(`✖ ${what} ${JSON.stringify(more)}\n   after ${did.slice(-14).join(' > ')}`) }
/// The line is good again, and whoever sees that something went wrong presses what is offered.
const settle = async () => { if (!line) return; line.good(); await sleep(300); for (let k = 0; k < 3 && await app.find('Try again', 'button'); k++) { did.push('try again'); again++; await app.click('Try again', 'button'); await sleep(1500) } } // sleep: it tries
const stir = () => app.x11('mousemove', '--window', app.win, 300, 200 + below(50))
const goHome = async () => { for (let k = 0; k < 6 && !await app.find('Home', 'heading'); k++) { await app.key('Escape'); await sleep(500) } await app.see('Home', { role: 'heading' }) }
const want = async () => { const res = (await api.get(`/UserItems/Resume?userId=${api.userId}&mediaTypes=Video&limit=20`)).json.Items.map(i => i.Name), up = (await api.get(`/Shows/NextUp?userId=${api.userId}&enableResumable=false&limit=20`)).json.Items.map(i => i.Name); return { res, up: up.filter(n => !res.includes(n)) } }
/// The row "Continue watching", as names.
const row = async () => (await app.buttons()).filter(b => /^(Resume|Play) /.test(b)).map(b => b.replace(/^Resume /, 'R ').replace(/^Play /, 'P '))
const short = t => { const m = /(Alder|Birch) S(\d+)E(\d+)/.exec(t) ?? /(Alder|Birch).*?(?:S|Season )(\d+).*?(?:E|Episode )(\d+)/.exec(t); return m ? `${t[0]} ${m[1]} S${m[2].padStart(2, 0)}E${m[3].padStart(2, 0)}` : t }
const checkHome = async () => { homes++; const t = Date.now(); let a, w; const ok = await until('home to agree', async () => { a = (await row()).map(short); w = await want(); const b = [...w.res.map(n => `R ${n}`), ...w.up.map(n => `P ${n}`)]; return b.slice(0, a.length).join() === a.join() && (a.length === b.length || a.length >= 5) }, 6000).then(() => true, () => false); if (ok) slowHome = Math.max(slowHome, Date.now() - t); else fault('Home says something else than the server', { home: a, server: w, raw: (await row()).slice(0, 3) }) }
/// In the player, with `n`: jumps about, and leaves or lets it end.
const watch = async (n, from) => {
  plays++; stir(); await app.see('Position', { ms: 15000 }); let at = -1, seen = -1
  if (!await until('the right picture', async () => { at = await app.position(); seen = await picture(); const d = Math.abs(seen - at - .5) % 240; return seen >= 0 && Math.min(d, 240 - d) < 1.6 && at >= from - 1 && at <= from + 9 }, 8000).then(() => 1, () => 0)) fault('it starts elsewhere', { n, from, at, seen })
  for (let round = 0; round < 3; round++) {
    const what = pick(['leave', 'leave', 'jump', 'jump', 'end', 'arrows', 'next'])
    if (line && !['leave', 'end', 'next'].includes(what) && below(3)) await line.trouble(); else await settle()
    if (what === 'jump' || what === 'arrows') { stir(); if (what === 'jump') { const c = await app.find('Position'); if (c) await app.clickAt(c.x + 7 + (c.w - 14) * (.02 + .85 * next()), c.y + c.h / 2) } else for (let k = below(6); k >= 0; k--) await app.key(pick(['Right', 'Left'])); await sleep(below(1500)); did.push(what); continue }
    if (what === 'end' || what === 'next') {
      stir(); const c = await app.find('Position'); if (!c) continue; await app.clickAt(c.x + 7 + (c.w - 14) * .99, c.y + c.h / 2); did.push(`${n} to its end`); const f = follow(n)
      if (f) { follows++; if (!await until('the next one', async () => await now() === f, 14000).then(() => 1, () => 0)) { fault('the next episode does not come', { n, f, now: await now(), page: (await app.buttons()).slice(0, 8) }); return } if (!await until('it to be seen', async () => (await state(n)).played, 3000).then(() => 1, () => 0)) fault('the one before is not marked', { n, ...await state(n) }); did.push(`${f} by itself`); return watch(f, 0) }
      if (!await until('the page', async () => !await app.find('Position'), 14000).then(() => 1, () => 0)) fault('after the last one the player stays', { n }); await sleep(500); if (!(await state(n)).played) fault('the last one is not marked', { n, ...await state(n) }); return
    }
    break
  }
  await settle(); if (line) await until('a picture', async () => await picture() >= 0, 15000)
  stir(); await sleep(below(2) ? 0 : 1200); if (line && below(2)) await line.trouble(); at = await app.position().catch(() => -1); await app.key('Escape'); did.push(`${n} left at ${at}`); let s
  if (line) { await sleep(below(4000)); await settle() } // sleep: it stays bad for a while
  if (at < 0) return
  if (!await until('the place', async () => { s = await state(n); return at < LONG * .05 - 3 ? s.at === 0 : at > LONG * .9 + 3 ? s.played : at < LONG * .05 + 3 || at > LONG * .9 - 3 || Math.abs(s.at - at) <= 3 }, 5000).then(() => 1, () => 0)) fault('the server has another place', { n, at, ...s })
}
const open = async () => {
  const cards = (await app.buttons()).filter(b => /^(Resume|Play) /.test(b))
  if (cards.length && below(3)) { const b = pick(cards.slice(0, 3)), n = short(b).slice(2), s = await state(n); did.push(`Home: ${b}`); await app.click(b, 'button'); if (b.startsWith('Resume')) resumes++; return watch(n, b.startsWith('Resume') ? s.at : 0) }
  await app.click('Series', 'button'); await app.see('Series', { role: 'heading' }); const show = pick(['Alder', 'Birch']); await app.click(show, 'button'); await app.see(show, { role: 'heading' }); const n = pick(names.filter(x => x.startsWith(show))); stir(); const H = (await app.size()).height; for (let k = 0; k < 40; k++) { const c = await app.find(n, 'button'); if (c && c.y + c.h < H - 10) break; app.x11('click', 5); await sleep(60) } await sleep(400)
  await app.click(n, 'button'); await app.see(n, { role: 'heading' }); const s = await state(n), b = (await app.buttons()).find(x => x.startsWith('Resume')); did.push(`page of ${n}, ${b ?? 'Play'}`)
  if ((s.at > 0) !== !!b) { await sleep(1500); if ((s.at > 0) !== !!(await app.buttons()).find(x => x.startsWith('Resume'))) fault('its page is wrong about resuming', { n, ...s, b }) }
  await app.click(b ?? 'Play', 'button'); if (b) resumes++; return watch(n, b ? s.at : 0)
}
const end = Date.now() + seconds * 1000
try { while (Date.now() < end && faults < 4) { await open(); await app.check(); await goHome(); await checkHome(); } } catch (e) { fault(e.message.split('\n')[0], { page: (await app.text().catch(() => [])).slice(0, 14) }) }
console.log(`shows, seed ${seed}: ${plays} episodes, ${follows} by themselves, ${resumes} resumed, ${homes} looks at Home, which agreed within ${slowHome} ms,${line ? ` trouble: ${line.said()}, tried again ${again} times,` : ''} ${faults} faults`)
await person.leave().catch(() => {}); if (line) line.close(); await server.close(); rmSync(dir, { recursive: true, force: true }); process.exit(faults ? 1 : 0)
