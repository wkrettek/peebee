// Measures a web client, with its own server behind it, on a library of 2,000 films with posters:
//   node perf/client.mjs jellyfin|peebee|floor [STAGE,...]
// Stages: start browse scroll play idle. Naming some runs only those, and keeps the other saved results.
// DRY=1 node perf/client.mjs peebee start,browse prints counts without reading or writing saved results.
// PEEBEE_FILE_COUNTS=1 adds the server's file and database reads and prints results without saving them.
// PEEBEE_DRAW_COUNTS=1 profiles Peebee paint calls during browse and idle.
// The floor is the same Chrome with a page that does nothing but the thing measured.
// Nothing else may run meanwhile. Jellyfin's scan alone takes a few minutes.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { cpus, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileCounts } from './file-counts.mjs'
import { drawCounts } from './draw-counts.mjs'
const target = process.argv[2], STAGES = ['start', 'browse', 'scroll', 'play', 'idle'], only = process.argv[3]?.split(',') ?? STAGES
if (!['jellyfin', 'peebee', 'floor'].includes(target) || only.some(s => !STAGES.includes(s))) { console.error(`usage: node perf/client.mjs jellyfin|peebee|floor [${STAGES.join(',')}]`); process.exit(2) }
const countDraws = process.env.PEEBEE_DRAW_COUNTS === '1'
if (countDraws && (target !== 'peebee' || only.some(s => s !== 'browse' && s !== 'idle'))) {
  console.error('PEEBEE_DRAW_COUNTS=1 needs Peebee browse and/or idle'); process.exit(2)
}
const want = s => only.includes(s), here = dirname(fileURLToPath(import.meta.url)), FILMS = Number(process.env.FILMS ?? 2000)
const countFiles = process.env.PEEBEE_FILE_COUNTS === '1', dry = process.env.DRY || countFiles || countDraws
if (countFiles && (target !== 'peebee' || !(want('start') || want('browse')))) {
  console.error('PEEBEE_FILE_COUNTS=1 needs the Peebee start or browse stage'); process.exit(2)
}
process.env.TARGET = target === 'floor' ? 'peebee' : target
// Jellyfin's server shows our client in the tests. Here it has to show its own.
if (target === 'jellyfin') { process.env.PEEBEE_WEB = join(dirname(process.env.JELLYFIN), 'jellyfin-web'); if (!existsSync(process.env.PEEBEE_WEB)) throw Error(`no web client in ${process.env.PEEBEE_WEB}: run tools/setup.sh reference`) }
const { Api, MEDIA, PASS, USER, addLibrary, finishSetup, sleep, until } = await import('../e2e/lib.mjs')
const { Server } = await import('../e2e/server.mjs')
const { chromium } = createRequire(join(here, '../e2e/clients.mjs'))(process.env.PLAYWRIGHT ?? 'playwright')

const saved = join(here, `results/client-${target}.json`), dir = mkdtempSync(join(tmpdir(), 'client-'))
const out = !dry && existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : { target, films: FILMS, cpu: '', results: {} }
if (out.cpu && out.cpu !== cpus()[0].model) throw Error(`the saved results are from another machine (${out.cpu}): measure everything again`)
out.cpu = cpus()[0].model
const note = (k, v) => { out.results[k] = v; if (!dry) writeFileSync(saved, JSON.stringify(out, null, 2) + '\n'); console.log(`${k.padEnd(28)} ${String(v).padStart(10)}`) }
const round = (n, d = 1) => +n.toFixed(d), middle = a => [...a].sort((x, y) => x - y)[a.length >> 1]

// --- the browser --------------------------------------------------------------------------------
const tick = +execFileSync('getconf', ['CLK_TCK'])
const stat = pid => { try { const s = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return { parent: +s[1], cpu: (+s[11] + +s[12]) / tick } } catch { return null } }
/// All of Chrome's processes, because a client also makes work for the ones that draw and play.
function chromes(dir) {
  const all = readdirSync('/proc').filter(p => /^\d+$/.test(p)).map(Number), top = all.find(p => { try { const c = readFileSync(`/proc/${p}/cmdline`, 'utf8'); return c.includes(`--user-data-dir=${dir}`) && !c.includes('--type=') } catch { return false } })
  const mine = new Set([top]); for (let more = true; more;) { more = false; for (const p of all) if (!mine.has(p) && mine.has(stat(p)?.parent)) { mine.add(p); more = true } }
  return [...mine]
}
const memory = pids => round(pids.reduce((n, p) => { try { return n + +readFileSync(`/proc/${p}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1] } catch { return n } }, 0) / 1024)
const cpu = pids => pids.reduce((n, p) => n + (stat(p)?.cpu ?? 0), 0)

let profiles = 0
class Browser {
  static async open() {
    const b = new Browser(); b.dir = join(dir, `profile-${++profiles}`)
    b.ctx = await chromium.launchPersistentContext(b.dir, { channel: process.env.CHROME_CHANNEL ?? 'chrome', headless: true, viewport: { width: 1280, height: 720 }, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
    b.page = b.ctx.pages()[0]; b.net = await b.ctx.newCDPSession(b.page); await b.net.send('Network.enable')
    b.bytes = 0; b.requests = 0
    b.net.on('Network.loadingFinished', e => { b.bytes += e.encodedDataLength; b.requests++ })
    // `shown(what, since)` gives the time at which a frame with it was drawn. It looks once a frame.
    await b.ctx.addInitScript(() => {
      addEventListener('pointerdown', e => { window.pressed = e.timeStamp }, true); addEventListener('keydown', e => { window.pressed = e.timeStamp }, true)
      window.shown = (test, ms = 60000) => new Promise((done, fail) => {
        const f = eval(test), from = performance.now()
        const look = () => { if (f()) return requestAnimationFrame(() => done(performance.now())); if (performance.now() - from > ms) return fail(Error(`never shown: ${test}`)); requestAnimationFrame(look) }
        look()
      })
    })
    return b
  }
  shown(test) { return this.page.evaluate(t => window.shown(t), `(${test})`) }
  /// The time from a press to the frame that shows `test`.
  async after(press, test) {
    await this.page.evaluate(t => { window.pressed = 0; window.answer = window.shown(`(() => window.pressed && (${t})())`) }, `(${test})`)
    await press(); return this.page.evaluate(async () => (await window.answer) - window.pressed)
  }
  pids() { return chromes(this.dir) }
  close() { return this.ctx.close() }
}

// These ceilings describe the default Peebee library and viewport in SPEC.md.
const BROWSE_BUDGETS = {
  home: { requests: 29, bytes: 256 * 1024 },
  library: { requests: 33, bytes: 448 * 1024 },
  film_info: { requests: 1, bytes: 2 * 1024 },
  film_poster: { requests: 1, bytes: 32 * 1024 },
  back: { requests: 1, bytes: 128 * 1024 },
}

function checkBrowseBudgets(totals) {
  const over = []
  for (const [name, budget] of Object.entries(BROWSE_BUDGETS)) {
    const step = totals[name]
    if (!step) throw Error(`browse: missing ${name} counts`)
    for (const metric of ['requests', 'bytes']) {
      if (step[metric] > budget[metric]) over.push(`${name}_${metric} ${step[metric]} > ${budget[metric]}`)
    }
  }
  if (over.length) throw Error(`web navigation exceeded its budgets:\n${over.join('\n')}`)
}

// Charge HTTP requests and encoded response bytes to the press that started them. A poster can
// finish after the next press. Count the first visit only, before the warm repeats.
function browseCounts(net) {
  const totals = {}, pending = new Map()
  const start = name => totals[name] = { requests: 0, bytes: 0 }
  let current
  net.on('Network.requestWillBeSent', ({ requestId, request, redirectResponse }) => {
    let step = redirectResponse ? pending.get(requestId) : current
    if (!step || !/^https?:/.test(request.url)) return
    // Only the larger poster gets its own allowance. A redirect keeps the original charge.
    if (step === totals.film && totals.film_poster) {
      const poster = /^\/Items\/[^/]+\/Images\/Primary$/.test(new URL(request.url).pathname)
      step = poster ? totals.film_poster : totals.film_info
    }
    if (redirectResponse) step.bytes += redirectResponse.encodedDataLength
    step.requests++
    pending.set(requestId, step)
  })
  net.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
    const step = pending.get(requestId)
    if (!step) return
    step.bytes += encodedDataLength
    pending.delete(requestId)
  })
  net.on('Network.loadingFailed', ({ requestId }) => pending.delete(requestId))
  return {
    begin(name) {
      current = start(name)
      if (target === 'peebee' && name === 'film') { start('film_info'); start('film_poster') }
    },
    stop() { current = null },
    save(write) {
      if (pending.size) throw Error(`browse: ${pending.size} unfinished requests`)
      // Keep film_requests and film_bytes comparable with earlier runs.
      if (totals.film_poster) {
        for (const metric of ['requests', 'bytes']) totals.film[metric] = totals.film_info[metric] + totals.film_poster[metric]
      }
      for (const [name, step] of Object.entries(totals)) {
        write(`${name}_requests`, step.requests)
        write(`${name}_bytes`, step.bytes)
      }
      if (target === 'peebee' && FILMS === 2000) checkBrowseBudgets(totals)
    }
  }
}

/// Clicks where something is, as a hand does. A quarter in, because Jellyfin shows more buttons in the middle.
const click = async (p, what) => { const r = await what.boundingBox(); await p.mouse.click(r.x + r.width / 4, r.y + r.height / 4) }

// --- the two clients ----------------------------------------------------------------------------
const visible = `const seen = e => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight }`
const PEEBEE = {
  signIn: `() => { ${visible}; return seen(document.querySelector('#access input[aria-label="Password"]')) }`,
  async enter(p) { for (const [n, t] of [['Name', USER], ['Password', PASS]]) { await click(p, p.locator(`#access input[aria-label="${n}"]`)); await p.keyboard.type(t) } await p.keyboard.press('Enter') },
  home: `() => { ${visible}; return seen(document.querySelector('#access button[aria-label="Films"]')) }`,
  openLibrary: p => click(p, p.locator('#access button[aria-label="Films"]').first()),
  // Posters are there, not only their names.
  library: `() => { ${visible}; return [...document.querySelectorAll('#pictures img')].filter(e => e.complete && e.naturalWidth).length >= 5 && seen(document.querySelector('#access button[aria-label^="Amber Amber 0"]')) }`,
  openFilm: p => click(p, p.locator('#access button[aria-label^="Amber Amber 0"]').first()),
  film: `() => { ${visible}; return seen(document.querySelector('#access button[aria-label="Play"]')) }`,
  back: p => click(p, p.locator('#access button[aria-label="Back"]').first()),
  play: p => click(p, p.locator('#access button[aria-label="Play"]').first()),
}
const JELLYFIN = {
  signIn: `() => { ${visible}; return seen(document.querySelector('#txtManualPassword')) || seen(document.querySelector('.btnManual')) }`,
  async enter(p) { if (await p.isVisible('.btnManual')) await p.click('.btnManual'); await p.click('#txtManualName'); await p.keyboard.type(USER); await p.click('#txtManualPassword'); await p.keyboard.type(PASS); await p.keyboard.press('Enter') },
  home: `() => { ${visible}; return [...document.querySelectorAll('.card')].some(e => seen(e) && /Films/.test(e.textContent)) }`,
  openLibrary: p => click(p, p.locator('.card:visible', { hasText: 'Films' }).first()),
  library: `() => { ${visible}; return [...document.querySelectorAll('#moviesPage:not(.hide) .card img')].filter(e => seen(e) && e.complete && e.naturalWidth).length >= 5; }`,
  openFilm: p => click(p, p.locator('#moviesPage .card:visible').first()),
  film: `() => { ${visible}; return location.hash.includes('details') && [...document.querySelectorAll('.btnPlay')].some(seen) }`,
  back: p => p.goBack(),
  play: p => click(p, p.locator('.btnPlay:visible').first()),
}
// Nothing but what is measured: two boxes, a list of posters, and a film, with no app around them.
const FLOOR = {
  signIn: `() => !!document.querySelector('input[type=password]')`, enter: p => p.evaluate(() => go('home')),
  home: `() => !!document.querySelector('#open')`, openLibrary: p => click(p, p.locator('#open').first()),
  library: `() => { const i = document.querySelectorAll('img'); return i.length > 0 && [...i].slice(0, 5).every(e => e.complete && e.naturalWidth) }`, openFilm: p => click(p, p.locator('img').first()),
  film: `() => !!document.querySelector('#play')`, back: p => p.evaluate(() => go('list')), play: p => click(p, p.locator('#play').first()),
}
const FLOOR_PAGE = `<!doctype html><meta charset=utf-8><body style="margin:0;background:#111"><script>
const pages = { in: '<input><input type=password>', home: '<button id=open onclick="go(\\'list\\')">Films</button>',
  list: Array.from({ length: ${FILMS} }, (_, i) => '<img loading=lazy width=150 height=225 style="margin:8px" onclick="go(\\'film\\')" src="/poster?' + i + '">').join(''),
  film: '<button id=play onclick="v.src=\\'/film\\';v.play()">Play</button><video id=v style="width:100%"></video>' }
const go = n => { document.body.innerHTML = pages[n] }; go('in')</script>`

// --- the library --------------------------------------------------------------------------------
const lib = join(dir, 'films'); mkdirSync(lib)
const clip = join(dir, 'clip.mp4'), long = join(dir, 'long.mp4'), poster = join(dir, 'poster.jpg')
copyFileSync(`${MEDIA}/movies/A Green Sea (2005)/A Green Sea (2005).mp4`, clip); copyFileSync(`${MEDIA}/movies/Long Drift (2010)/Long Drift (2010).mp4`, long)
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=size=600x900:rate=1', '-frames:v', '1', '-q:v', '4', poster])
const word = i => ['Amber', 'Basalt', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Jasper'][i % 10]
for (let i = 0; i < FILMS; i++) { const n = `${word(i)} ${word(Math.floor(i / 10))} ${i} (${1950 + i % 75})`, d = join(lib, n); mkdirSync(d); linkSync(i ? clip : long, join(d, `${n}.mp4`)); linkSync(poster, join(d, 'poster.jpg')) }

async function open(reads) {
  if (target === 'floor') {
    // As small as the posters that Peebee asks for.
    const small = join(dir, 'small.jpg'); execFileSync('ffmpeg', ['-v', 'error', '-i', poster, '-vf', 'scale=300:450', '-q:v', '4', small])
    const picture = readFileSync(small), film = readFileSync(long)
    const http = createServer((q, s) => {
      if (q.url.startsWith('/poster')) return s.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'max-age=9999' }).end(picture)
      if (q.url !== '/film') return s.writeHead(200, { 'content-type': 'text/html' }).end(q.url === '/' ? FLOOR_PAGE : '')
      const [, a, b] = q.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [0, 0, ''], end = b ? +b : film.length - 1
      s.writeHead(206, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-range': `bytes ${+a}-${end}/${film.length}`, 'content-length': end - a + 1 }).end(film.subarray(+a, end + 1))
    })
    await new Promise(r => http.listen(0, '127.0.0.1', r))
    return { url: `http://127.0.0.1:${http.address().port}/`, ui: FLOOR, close: async () => { http.closeAllConnections(); http.close() } }
  }
  const server = await Server.fresh({ env: reads?.env })
  try {
    await finishSetup(server.url); const api = await new Api(server.url).as('bench')
    await addLibrary(api, 'Films', 'movies', lib); await api.post('/Library/Refresh')
    const used = () => stat(server.proc.pid).cpu
    await until('the scan', async () => { const r = await api.items('recursive=true&includeItemTypes=Movie&sortBy=Runtime&limit=1&fields=Path'); return r.TotalRecordCount === FILMS && r.Items[0]?.RunTimeTicks > 0 }, 1800000)
    for (let a = -1; used() - a > 0.03;) { a = used(); await sleep(2000) }
    return { url: `${server.url}/web/`, ui: target === 'jellyfin' ? JELLYFIN : PEEBEE, close: () => server.close() }
  } catch (e) { await server.close(); throw e }
}

let it, browsing
try {
  const reads = countFiles ? fileCounts(dir, process.env.PEEBEE ?? join(here, '../build/peebee')) : null
  it = await open(reads)
  const { url, ui } = it, times = 5
  if (want('start')) {
    const cold = [], warm = []; let bytes, requests
    for (let i = 0; i < times; i++) {
      const b = await Browser.open()
      if (!i) reads?.begin('start')
      await b.page.goto(url, { waitUntil: 'commit' }); cold.push(await b.shown(ui.signIn)); await sleep(1500); ({ bytes, requests } = b)
      if (!i) reads?.stop()
      await b.page.goto('about:blank'); await b.page.goto(url, { waitUntil: 'commit' }); warm.push(await b.shown(ui.signIn)); await b.close()
    }
    note('start_kb', round(bytes / 1024)); note('start_requests', requests); note('start_ms', round(middle(cold), 0)); note('start_again_ms', round(middle(warm), 0))
  }
  if (only.some(s => s !== 'start')) {
    const b = browsing = await Browser.open(), p = b.page
    const draws = countDraws ? await drawCounts(b.net, url) : null
    await p.goto(url); await b.shown(ui.signIn)
    const counts = want('browse') ? browseCounts(b.net) : null
    const begin = name => { counts?.begin(name); if (counts) reads?.begin(name) }
    if (counts && draws) await draws.begin('home')
    begin('home')
    await ui.enter(p); await b.shown(ui.home); await sleep(3000)
    if (counts && draws) await draws.begin('library')
    begin('library')
    const first = await b.after(() => ui.openLibrary(p), ui.library); await sleep(2000)
    if (want('browse')) {
      note('library_ms', round(first, 0)); const film = [], back = []
      for (let i = 0; i < times; i++) {
        if (!i) {
          if (draws) await draws.begin('film')
          begin('film')
        }
        film.push(await b.after(() => ui.openFilm(p), ui.film)); await sleep(700)
        if (!i) {
          if (draws) await draws.begin('back')
          begin('back')
        }
        const from = performance.now(); await ui.back(p); await b.shown(ui.library); back.push(performance.now() - from); await sleep(700)
        if (!i) {
          counts.stop(); reads?.stop()
          if (draws) await draws.stop()
        }
      }
      counts.save(note)
      note('film_ms', round(middle(film), 0)); note('back_ms', round(middle(back), 0))
    }
    if (want('scroll')) {
      // 6,000 pixels, about as fast as a hand on a wheel.
      await p.mouse.move(600, 400); const pids = b.pids(), used = cpu(pids)
      await p.evaluate(() => { window.frames = []; let last = 0; const f = t => { if (last) frames.push(t - last); last = t; if (window.frames) requestAnimationFrame(f) }; requestAnimationFrame(f) })
      for (let i = 0; i < 100; i++) { await p.mouse.wheel(0, 60); await sleep(16) }
      const gaps = await p.evaluate(() => { const g = window.frames; window.frames = null; return g }); await sleep(1500)
      gaps.sort((x, y) => x - y)
      note('scroll_late_percent', round(gaps.filter(g => g > 25).length / gaps.length * 100)); note('scroll_worst_ms', round(gaps.at(-1), 0)); note('scroll_cpu_ms', round((cpu(pids) - used) * 1000, 0))
      note('memory_mb', memory(b.pids()))
    }
    if (want('idle')) {
      await sleep(5000)
      if (draws) {
        await draws.begin('idle_20s')
        await sleep(20000)
        await draws.stop()
      } else {
        const pids = b.pids(), used = cpu(pids)
        await sleep(20000)
        note('idle_cpu_ms_per_min', round((cpu(pids) - used) * 3000, 0))
      }
    }
    if (want('play')) {
      if (want('scroll')) { await p.mouse.wheel(0, -20000); await sleep(1500) }
      const drawn = `() => { const v = document.querySelector('video'); return !!v && v.readyState >= 2 && v.getVideoPlaybackQuality().totalVideoFrames > 0 }`
      await b.after(() => ui.openFilm(p), ui.film); await sleep(1500); note('play_ms', round(await b.after(() => ui.play(p), drawn), 0))
      await sleep(6000); const pids = b.pids(), used = cpu(pids); await sleep(15000); note('play_cpu_percent', round((cpu(pids) - used) / 15 * 100)); note('play_memory_mb', memory(b.pids()))
    }
    if (draws) await draws.save(note)
    await b.close()
    browsing = null
  }
  reads?.save(note)
} finally {
  if (browsing) await browsing.close().catch(() => {})
  if (it) await it.close().catch(() => {})
  rmSync(dir, { recursive: true, force: true })
}
process.exit(0)
