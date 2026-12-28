// Measures the Linux client on a library with posters, behind a relay that counts what passes:
//   node perf/native.mjs [FILMS]      2,000 if none is given. PEEBEE_CLIENT=path picks the build
// Only for comparing two builds on one machine, with nothing else running: nothing is saved. Without a graphics
// chip most of the processor's time is drawing, in threads named llvmpipe. "own" leaves those out.
import { execFileSync } from 'node:child_process'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { Agent, createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
Object.assign(process.env, { TARGET: 'peebee', CLIENT: 'native' })
const { Api, MEDIA, PASS, USER, addLibrary, finishSetup, sleep, until } = await import('../e2e/lib.mjs')
const { Server } = await import('../e2e/server.mjs'), { Person } = await import('../e2e/clients.mjs')
const FILMS = Number(process.argv[2] ?? 2000); if (!Number.isInteger(FILMS) || FILMS < 100) { console.error('usage: node perf/native.mjs [FILMS]      at least 100'); process.exit(2) }

const tick = +execFileSync('getconf', ['CLK_TCK']), middle = a => [...a].sort((x, y) => x - y)[a.length >> 1]
/// Milliseconds of processor time, of all threads or without those that draw.
const cpu = (pid, own) => readdirSync(`/proc/${pid}/task`).reduce((n, t) => { try { const s = readFileSync(`/proc/${pid}/task/${t}/stat`, 'utf8'), f = s.slice(s.lastIndexOf(')') + 2).split(' '); return own && s.includes('(llvmpipe') ? n : n + (+f[11] + +f[12]) * 1000 / tick } catch { return n } }, 0)
const memory = pid => +readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1] / 1024
const note = (what, value, unit) => console.log(`${what.padEnd(34)} ${value.toFixed(unit === 'ms' && value < 10 ? 1 : 0).padStart(9)} ${unit}`)
const quiet = async pid => { for (let a = -1; cpu(pid) - a > 20;) { a = cpu(pid); await sleep(500) } }

const dir = mkdtempSync(join(tmpdir(), 'native-perf-')), lib = join(dir, 'films'), word = i => ['Amber', 'Basalt', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Jasper'][i % 10]
let server, relay, person
try {
  mkdirSync(lib); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=size=600x900:rate=1', '-frames:v', '1', '-q:v', '4', join(dir, 'poster.jpg')])
  for (let i = 0, of; i < FILMS; i++) {
    // A file can have about 65,000 names on ext4.
    if (i % 20000 === 0) { of = join(dir, `${i}`); copyFileSync(`${MEDIA}/movies/A Green Sea (2005)/A Green Sea (2005).mp4`, `${of}.mp4`); copyFileSync(join(dir, 'poster.jpg'), `${of}.jpg`) }
    const n = `${word(i)} ${word(Math.floor(i / 10))} ${i} (${1950 + i % 75})`, d = join(lib, n); mkdirSync(d); linkSync(`${of}.mp4`, join(d, `${n}.mp4`)); linkSync(`${of}.jpg`, join(d, 'poster.jpg'))
  }
  server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('bench')
  await addLibrary(api, 'Films', 'movies', lib); await api.post('/Library/Refresh')
  await until('the scan', async () => (await api.items('recursive=true&includeItemTypes=Movie&limit=1')).TotalRecordCount === FILMS, 1800000); await quiet(server.proc.pid)

  const seen = { requests: 0, bytes: 0, connections: 0 }, agent = new Agent({ keepAlive: true }), { hostname: host, port } = new URL(server.url)
  relay = createServer((q, s) => {
    seen.requests++
    q.pipe(request({ host, port, path: q.url, method: q.method, headers: q.headers, agent }, r => { s.writeHead(r.statusCode, r.rawHeaders); r.on('data', d => { seen.bytes += d.length }); r.pipe(s) }).on('error', () => s.destroy()))
  }).on('connection', () => seen.connections++)
  await new Promise(r => relay.listen(0, '127.0.0.1', r))
  /// What passed since the last time.
  const passed = what => { note(`${what}: requests`, seen.requests, ''); note(`${what}: data`, seen.bytes / 1000, 'kB'); seen.requests = seen.bytes = 0 }

  person = new Person(`http://127.0.0.1:${relay.address().port}`); let app = await person.open()
  const pid = () => app.proc.pid, card = all => all.find(c => c.role === 'button' && /^[A-Z][a-z]+ [A-Z][a-z]+ \d+$/.test(c.name) && c.w > 0 && c.y > 0), has = (all, name) => all.some(c => c.name === name && c.w > 0)
  /// From a press to the frame that shows it.
  const after = async (press, test) => { const from = performance.now(); press(); for (;;) { try { if (test(await app.controls())) return performance.now() - from } catch { /* half written */ } if (performance.now() - from > 60000) throw Error(`never shown: ${test}`); await sleep(1) } }
  const click = c => { app.x11('mousemove', '--window', app.win, Math.round(c.x + c.w / 2), Math.round(c.y + c.h / 2)); return () => app.x11('click', 1) }

  await app.fill('Name', USER); await app.fill('Password', PASS); seen.requests = seen.bytes = 0
  await app.click('Sign in', 'button'); await app.see('Films', { role: 'button' }); await sleep(1500); await quiet(pid()); passed('home'); note('home: memory', memory(pid()), 'MB')
  note('library', await after(click(await app.find('Films', 'button')), a => !has(a, 'Search') && card(a)), 'ms'); await sleep(1500); await quiet(pid()); passed('library')
  const film = [], back = []
  for (let i = 0; i < 7; i++) {
    film.push(await after(click(card(await app.controls())), a => has(a, 'Play'))); await sleep(500); if (!i) passed('film')
    back.push(await after(() => app.x11('key', 'Escape'), a => !has(a, 'Play') && card(a))); await sleep(500); await quiet(pid()); if (!i) passed('back')
  }
  note('film', middle(film), 'ms'); note('back', middle(back), 'ms'); seen.requests = seen.bytes = 0
  app.x11('mousemove', '--window', app.win, 640, 400); let all = cpu(pid()), own = cpu(pid(), true)
  for (let i = 0; i < 60; i++) { app.x11('click', 5); await sleep(16) }
  await quiet(pid()); note('60 turns of the wheel: processor', cpu(pid()) - all, 'ms'); note('60 turns of the wheel: own', cpu(pid(), true) - own, 'ms'); passed('scrolling'); note('scrolling: memory', memory(pid()), 'MB')
  all = cpu(pid()); await sleep(15000); note('untouched for a minute: processor', (cpu(pid()) - all) * 4, 'ms'); note('connections so far', seen.connections, '')
  seen.requests = seen.bytes = 0; app = await person.reopen(); await app.see('Films', { role: 'button' }); await sleep(1500); await quiet(pid()); passed('next start')
} finally { await person?.leave(); relay?.closeAllConnections(); relay?.close(); if (server) await server.close(); rmSync(dir, { recursive: true, force: true }) }
process.exit(0)
