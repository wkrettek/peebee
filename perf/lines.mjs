// How long people wait for our own apps at our own server, over a line, and what goes over it:
//   sudo -E node perf/lines.mjs [--apps web,native] [--lines home,away,phone,bad,near,far] [--films 5000] [--times 3] [--out FILE]
// The server is here and the app is at the other end of a line (perf/line.c), with real TCP at both ends. Lines: home 1 ms;
// away 20 ms, 50 Mbit/s; phone 60 ms, 5 Mbit/s, 1% lost; bad 150 ms, 1.5 Mbit/s, 3% lost.
// For each step: ms from the press until it is on the screen, and KB and packets up and down until the line is quiet again.
// Round trips are what a step gets slower by on a line with 100 ms more and nothing else wrong, divided by those 100 ms: how
// often somebody waits for the server, one after the other. Two more lines, near and far, are there for that.
// The screen is looked at every 20 ms, so that is how exact a time is. Nothing else may run meanwhile.
import { execFile, execFileSync, spawn } from 'node:child_process'
import { closeSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const me = fileURLToPath(import.meta.url), here = dirname(me)
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : process.argv[i + 1] }
// There and back in ms, kbit/s, and how much is lost in percent.
const LINES = { home: [1, 940000, 0], away: [20, 50000, 0], phone: [60, 5000, 1], bad: [150, 1500, 3], near: [1, 100000, 0], far: [101, 100000, 0] }
const middle = a => [...a].sort((x, y) => x - y)[a.length >> 1], sleep = ms => new Promise(r => setTimeout(r, ms))

if (process.argv[2] === '--far') await far(); else await near()

/// Here: the library, the server, and one line after the other.
async function near() {
  const apps = option('apps', 'web,native').split(','), names = option('lines', Object.keys(LINES).join()).split(','), films = +option('films', 5000), times = +option('times', 3)
  const bad = names.filter(n => !LINES[n]); if (bad.length) { console.error(`no such line: ${bad}. There are ${Object.keys(LINES).join(', ')}`); process.exit(2) }
  const { Api, addLibrary, finishSetup, until } = await import('../e2e/lib.mjs'), { Server } = await import('../e2e/server.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'lines-')), space = `far${process.pid}`, program = join(dir, 'line'), lib = join(dir, 'films')
  const result = { cpu: cpus()[0].model, films, times, results: {} }
  let server, line
  try {
    execFileSync('gcc', ['-O2', join(here, 'line.c'), '-o', program]); execFileSync('ip', ['netns', 'add', space]); mkdirSync(lib)
    // A film of five minutes with 2.5 Mbit/s, as many are, and short ones.
    const long = join(dir, 'long.mp4'), short = join(dir, 'short.mp4'), poster = join(dir, 'poster.jpg')
    const film = (file, s, rate) => execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=1280x720:rate=24:duration=${s},noise=alls=12:allf=t`, '-f', 'lavfi', '-i', `sine=duration=${s}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '96', '-b:v', rate, '-maxrate', rate, '-bufsize', '5M', '-c:a', 'aac', '-movflags', '+faststart', file])
    film(long, 300, '2400k'); film(short, 2, '300k'); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=size=600x900:rate=1', '-frames:v', '1', '-q:v', '4', poster])
    const word = i => ['Amber', 'Basalt', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Jasper'][i % 10]
    for (let i = 0; i < films; i++) { const n = `${word(i)} ${word(Math.floor(i / 10))} ${i} (${1950 + i % 75})`, d = join(lib, n); mkdirSync(d); linkSync(i ? short : long, join(d, `${n}.mp4`)); linkSync(poster, join(d, 'poster.jpg')) }
    server = await Server.fresh(); await finishSetup(server.url); await server.stop(); server.public = true; await server.start(); const api = await new Api(server.url).as('lines')
    await addLibrary(api, 'Films', 'movies', lib); await api.post('/Library/Refresh')
    await until('the scan', async () => { const r = await api.items('recursive=true&includeItemTypes=Movie&sortBy=Runtime&limit=1'); return r.TotalRecordCount === films && r.Items[0]?.RunTimeTicks > 0 }, 1800000)
    const long0 = (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Amber Amber 0 ')).Items[0]
    for (const name of names) {
      const said = join(dir, `line-${name}`), f = openSync(said, 'w'), [ms, kbit, lost] = LINES[name]
      line = spawn(program, ['-', space, `${ms}`, `${kbit}`, `${lost}`, '7'], { stdio: ['ignore', f, 'inherit'] }); closeSync(f)
      await until('the line', () => readFileSync(said, 'utf8').startsWith('ready'), 5000)
      for (const app of apps) {
        const runs = []
        for (let i = 0; i < times; i++) {
          await api.watched(long0.Id, false)
          const { stdout: out, stderr } = await promisify(execFile)('ip', ['netns', 'exec', space, process.execPath, me, '--far', `http://10.9.0.1:${server.port}`, `${line.pid}`, said, name === 'home' ? 'long' : 'short'], { env: { ...process.env, CLIENT: app, no_proxy: '*', NO_PROXY: '*' }, timeout: 900000 }).catch(e => { throw Error(`${app}, ${name}: ${e.stderr}`) }); if (stderr) console.error(stderr)
          runs.push(JSON.parse(out.trim().split('\n').at(-1)))
        }
        const steps = {}
        for (const step of Object.keys(runs[0])) { const all = runs.map(r => r[step]).filter(Boolean); steps[step] = Object.fromEntries(Object.keys(all[0]).map(k => [k, middle(all.map(a => a[k]))])) }
        ;(result.results[app] ??= {})[name] = steps
        console.log(`\n${app}, ${name}`); console.table(steps)
      }
      line.kill(); await new Promise(r => line.once('exit', r)); line = null
    }
    for (const app of apps) {
      const { near, far } = result.results[app]; if (!near || !far) continue
      result.results[app].trips = Object.fromEntries(Object.keys(near).filter(s => near[s].ms !== undefined && far[s]).map(s => [s, +((far[s].ms - near[s].ms) / 100).toFixed(1)]))
      console.log(`\n${app}, round trips that somebody waits for`); console.table(result.results[app].trips)
    }
    if (option('out')) writeFileSync(option('out'), JSON.stringify(result, null, 1) + '\n')
  } finally {
    line?.kill(); await server?.close(); try { execFileSync('ip', ['netns', 'del', space], { stdio: 'ignore' }) } catch {}
    rmSync(dir, { recursive: true, force: true })
  }
}

/// There: one app, used once.
async function far() {
  const [url, line, said, how] = process.argv.slice(3), { Person } = await import('../e2e/clients.mjs'), { PASS, USER } = await import('../e2e/lib.mjs')
  const lines = () => readFileSync(said, 'utf8').trim().split('\n')
  /// What went over the line since the last time.
  const count = async () => { const n = lines().length; process.kill(+line, 'SIGUSR1'); while (lines().length === n) await sleep(5); const [dp, db, , up, ub] = lines().at(-1).split(' ').map(Number); return { up: ub, down: db, packets: dp + up } }
  const quiet = async () => { const all = { up: 0, down: 0, packets: 0 }; for (let still = 0, n = 0; still < 3 && n < 100; n++) { await sleep(300); const c = await count(); for (const k in all) all[k] += c[k]; still = c.packets ? 0 : still + 1 } return all }
  const out = {}
  let app, person
  const look = async (what, test, ms = 60000) => { for (const end = performance.now() + ms; performance.now() < end;) { try { if (await test()) return } catch {} await sleep(20) } throw Error(`never seen: ${what}`) }
  /// Does something, waits until it can be seen, and counts all that comes of it.
  const step = async (name, act, test, off = 0, settle = true) => {
    await quiet(); const from = performance.now(); await act(); await look(name, test); const ms = Math.round(performance.now() - from - off)
    const c = settle ? await quiet() : await count(); out[name] = { ms, up_kb: +(c.up / 1024).toFixed(1), down_kb: +(c.down / 1024).toFixed(1), packets: c.packets }
  }
  const has = (start, role) => async () => (await app.controls()).some(c => c.name.startsWith(start) && (!role || c.role === role) && c.w > 0)
  const press = async (start, role = 'button') => { const c = (await app.controls()).find(c => c.name.startsWith(start) && c.role === role && c.w > 0); await app.clickAt(c.x + c.w / 2, c.y + c.h / 2) }
  try {
    person = new Person(url)
    await step('open, never here before', async () => { app = await person.open() }, has('Password', 'textbox'))
    await app.fill('Name', USER); await app.fill('Password', PASS)
    await step('sign in', () => press('Sign in'), has('Films', 'button'))
    await app.close()
    await step('open, signed in', async () => { app = await person.open() }, has('Films', 'button'))
    await step('library', () => press('Films'), has('Amber Amber 0', 'button'))
    await step('to its end', () => app.key('end'), has('Jasper Jasper', 'button'))
    await app.key('home'); await look('its beginning', has('Amber Amber 0', 'button'))
    await step('film', () => press('Amber Amber 0'), has('Play', 'button'))
    await step('back', () => press('Back'), has('Amber Amber 0', 'button'))
    await press('Amber Amber 0'); await look('Play', has('Play', 'button'))
    await step('play', () => press('Play'), async () => await app.position() >= 1, 1000, false)
    await sleep(5000)
    // The controls come when the pointer moves.
    for (const x of [600, 640]) { if (app.page) await app.page.mouse.move(x, 300); else app.x11('mousemove', '--window', app.win, x, 300); await sleep(300) }
    // At the half of the slider. The time shows it at once, so it counts when a second of it has been played.
    await step('jump', async () => { const c = await app.see('Position'); await app.clickAt(c.x + c.w / 2, c.y + c.h / 2) }, async () => { const at = await app.position(); return at >= 151 && at < 200 }, 1000, false)
    if (how === 'long') {
      await app.key('escape'); await look('the film page', has('Play', 'button')); await quiet(); await sleep(20000); await count()
      await sleep(60000); const c = await count(); out['a minute of nothing'] = { up_kb: +(c.up / 1024).toFixed(1), down_kb: +(c.down / 1024).toFixed(1), packets: c.packets }
    }
  } catch (e) { console.error(`${e.stack}\n${(await app?.text().catch(() => []))?.slice(0, 30).join(' | ')}`); process.exitCode = 1 } finally { await person?.leave() }
  console.log(JSON.stringify(out)); process.exit()
}
