// Uses Jellyfin's own web client as a person would, and lists every call that didn't work.
//   TARGET=peebee|jellyfin node e2e/apps/web.mjs
// The client comes with real Jellyfin: tools/setup.sh reference. It is run, never read or copied.
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize } from 'node:path'
import { readyServer, MEDIA, USER, PASS, scan, sleep, until } from '../lib.mjs'

const files = join(dirname(process.env.JELLYFIN ?? ''), 'jellyfin-web'), shots = process.env.E2E_SHOTS ?? '/tmp'
if (!existsSync(files)) throw Error('Jellyfin\'s web client is missing: run tools/setup.sh reference, then . ~/.peebee/env')
const { server, admin } = await readyServer(), to = new URL(server.url), calls = []
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }
const door = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0])
  if (path === '/' || path.startsWith('/web')) {
    const f = join(files, normalize(path.replace(/^\/(web)?\/?/, '/') || '/')), at = f.endsWith('/') ? `${f}index.html` : f
    // A few calls start with /web too.
    if (existsSync(at)) { res.writeHead(200, { 'content-type': TYPES[extname(at)] ?? 'application/octet-stream' }); return res.end(readFileSync(at)) }
  }
  const call = { method: req.method, url: req.url, step, status: 0, body: '' }; calls.push(call)
  req.on('data', d => { if (call.body.length < 4000) call.body += d })
  const up = request({ host: to.hostname, port: to.port, method: req.method, path: req.url, headers: req.headers }, r => { call.status = r.statusCode; res.writeHead(r.statusCode, r.headers); r.pipe(res) })
  up.on('error', () => res.destroy()); res.on('close', () => up.destroy()); req.pipe(up)
})
door.on('upgrade', (req, socket, head) => {
  const call = { method: 'SOCKET', url: req.url, step, status: 0, body: '' }; calls.push(call)
  const up = connect(+to.port, to.hostname, () => { up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`); up.write(head); up.once('data', d => { call.status = +d.toString('latin1').split(' ')[1] }); up.pipe(socket); socket.pipe(up) })
  for (const s of [up, socket]) s.on('error', () => { up.destroy(); socket.destroy() })
})
let step = 'start'
await new Promise(r => door.listen(0, '127.0.0.1', r))
const home = mkdtempSync(join(tmpdir(), 'jfweb-')), url = `http://127.0.0.1:${door.address().port}`
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright')
const ctx = await chromium.launchPersistentContext(home, { channel: process.env.CHROME_CHANNEL ?? 'chrome', headless: true, viewport: { width: 1280, height: 720 }, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
const page = ctx.pages()[0] ?? await ctx.newPage(), said = []
page.setDefaultTimeout(15000)
page.on('pageerror', e => said.push(`${step}: error ${e.message}`)); page.on('console', m => { if (m.type() === 'error') said.push(`${step}: ${m.text().slice(0, 300)}`) })

const results = []
const shot = n => page.screenshot({ path: join(shots, `jfweb-${process.env.TARGET ?? 'peebee'}-${n}.png`) })
async function part(name, fn) {
  step = name
  try { const what = await fn(); results.push(`ok    ${name}${what ? `: ${what}` : ''}`) } catch (e) { results.push(`FAIL  ${name}: ${e.message.split('\n')[0].slice(0, 200)}`) }
  await shot(name.replaceAll(' ', '-')).catch(() => {})
}
const card = name => page.locator(`.card:visible`, { hasText: name }).first()
const video = () => page.evaluate(() => { const v = document.querySelector('video'); return v ? { at: v.currentTime, w: v.videoWidth, paused: v.paused, error: v.error?.message } : null })
const moving = async () => { let a; await until('the film to move', async () => { const v = await video(); if (!v?.w) return false; if (a === undefined) { a = v.at; return false } return v.at > a + 0.3 }, 20000); return `at ${(await video()).at.toFixed(1)} s` }
const open = async id => { await page.goto(`${url}/web/#/details?id=${id}`); await page.locator('.itemName:visible, h1:visible').first().waitFor(); await sleep(1500) }
const play = async (sel = '.btnPlay:visible') => { await page.locator(sel).first().click(); return moving() }
const leave = async () => { await page.goBack(); await until('the player to close', async () => !(await video())?.w, 8000); await sleep(800) }

await part('sign in', async () => {
  await page.goto(`${url}/web/`)
  const box = page.locator('#txtManualName'); const manual = page.locator('.btnManual:visible')
  await Promise.race([box.waitFor(), manual.waitFor()]); await sleep(800); if (await manual.isVisible()) await manual.click()
  await box.fill(USER); await page.locator('#txtManualPassword').fill(PASS); await page.locator('.manualLoginForm button[type=submit]').click()
  await card('Movies').waitFor()
})
await part('home', async () => { await sleep(2500); return (await page.locator('h2:visible').allInnerTexts()).join(', ') })
await part('films', async () => { await card('Movies').click(); await card('Red Tide').waitFor(); await sleep(1000); return `${await page.locator('.card:visible').count()} cards` })
await part('a film', async () => { await open((await admin.movie('Long Drift')).Id); return page.locator('.itemName:visible, h1:visible').first().innerText() })
await part('play', async () => play())
await part('seek', async () => { await page.keyboard.press('ArrowRight'); await sleep(500); await page.keyboard.press('ArrowRight'); return moving() })
await part('stop', leave)
await part('resume where it stopped', async () => {
  // Without opening the page again, as someone would who stopped by mistake.
  const r = await play('.btnPlay:visible'), at = (await video()).at; await leave(); if (at < 30) throw Error(`started at ${at}`); return r
})
await part('resume from another device', async () => { await admin.watchTo((await admin.movie('Long Drift')).Id, 100); await page.reload(); await open((await admin.movie('Long Drift')).Id); const r = await play(), at = (await video()).at; await leave(); if (at < 95) throw Error(`started at ${at}`); return r })
await part('play converted', async () => { await open((await admin.movie('Deep Trench')).Id); return play() })
await part('subtitles', async () => {
  await page.mouse.move(600, 300); await page.mouse.move(640, 360); await page.locator('.btnSubtitles:visible').first().click(); const rows = page.locator('.actionSheet:visible button'); await rows.first().waitFor(); const names = await rows.allInnerTexts(); await rows.last().click()
  await until('the line', () => page.evaluate(() => { const v = document.querySelector('video'); return [...(v?.textTracks ?? [])].some(t => t.mode !== 'disabled' && t.cues?.length) || /trench|down/i.test(document.querySelector('.videoSubtitles')?.textContent ?? '') }), 8000); return names.map(n => n.trim().replace(/\s+/g, ' ')).join(' | ')
})
await part('stop converted', leave)
await part('mark watched and favourite', async () => { const m = await admin.movie('Blue Reef'); await open(m.Id); await page.locator('.btnPlaystate:visible').first().click(); await page.locator('.btnUserRating:visible').first().click(); await until('the server to know', async () => { const s = await admin.state(m.Id); return s.Played && s.IsFavorite }, 5000) })
await part('a show', async () => { const s = (await admin.items('recursive=true&includeItemTypes=Series')).Items[0]; await open(s.Id); await page.getByText('Season 1').first().waitFor(); await page.locator('.cardText:visible a, a.cardText:visible, .cardText:visible button', { hasText: 'Season 1' }).first().click(); await page.getByText('Fin Tales S01E02').first().waitFor(); return (await page.locator('.listItem:visible, .card:visible').count()) + ' rows' })
await part('search', async () => { await page.goto(`${url}/web/#/search`); await page.locator('input:visible').first().fill('tide'); await card('Red Tide').waitFor() })
await part('dashboard', async () => { await page.goto(`${url}/web/#/dashboard`); await sleep(3000); return (await page.locator('h1:visible, h2:visible, h3:visible').allInnerTexts()).slice(0, 8).join(', ') })
await part('dashboard libraries', async () => { await page.goto(`${url}/web/#/dashboard/libraries`); await sleep(2500); return (await page.locator('.card:visible, .cardText:visible').allInnerTexts()).slice(0, 6).join(', ').replace(/\s+/g, ' ') })
await part('dashboard users', async () => { await page.goto(`${url}/web/#/dashboard/users`); await sleep(2500); await page.getByText(USER).first().waitFor() })
await part('settings', async () => { await page.goto(`${url}/web/#/mypreferencesmenu`); await sleep(2000) })
await part('sign out', async () => { await page.goto(`${url}/web/#/home`); await sleep(2000); await page.locator('header button:visible, .headerUserButton:visible').last().click(); await sleep(500); await page.locator('li:visible, a:visible, button:visible', { hasText: /sign out/i }).first().click(); await page.locator('#txtManualName, .btnManual').first().waitFor() })

console.log(results.join('\n'))
const seen = new Map()
for (const c of calls) { if (c.status > 0 && c.status < 400) continue; const k = `${c.status} ${c.method} ${c.url.split('?')[0].replace(/[0-9a-f]{32}|[0-9a-f-]{36}/g, 'ID')}`; const e = seen.get(k) ?? { n: 0, steps: new Set(), c }; e.n++; e.steps.add(c.step); seen.set(k, e) }
console.log(`\n${calls.length} calls. Those that failed:`); for (const [k, e] of seen) console.log(`${k}  x${e.n}  (${[...e.steps].join(', ')})  ${process.env.LONG ? e.c.url + ' ' + e.c.body : ''}`)
console.log('\nWhat the page complained of:'); for (const [m, n] of said.reduce((a, m) => a.set(m, (a.get(m) ?? 0) + 1), new Map())) console.log(`x${n} ${m}`)
await ctx.close(); rmSync(home, { recursive: true, force: true }); door.close(); await server.close(); process.exit(0)
