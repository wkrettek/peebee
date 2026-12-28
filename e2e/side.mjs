// Real Jellyfin and Peebee on one computer, at the ports that they choose themselves, and every app with either.
// Needs both programs and both clients, so it isn't part of the server's tests.
//   e2e/run.sh side
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDoor } from './apps/door.mjs'
import { Api, MEDIA, PASS, TARGET, USER, fillLibraries, finishSetup, sleep, until } from './lib.mjs'
import { Server, lookFor } from './server.mjs'
assert.equal(TARGET, 'jellyfin', 'run it with e2e/run.sh side')

const root = dirname(dirname(fileURLToPath(import.meta.url))), bin = process.env.PEEBEE ?? join(root, 'build/peebee'), ours = join(root, 'build/web'), theirs = join(dirname(process.env.JELLYFIN ?? ''), 'jellyfin-web')
for (const f of [bin, ours, theirs, join(root, 'build/peebee-client')]) if (!existsSync(f)) throw Error(`${f} is missing: build the server and the clients, and run tools/setup.sh reference`)
const ok = t => console.log(`✔ ${t}`), tmp = mkdtempSync(join(tmpdir(), 'side-')), running = new Set()
/// Peebee as anyone would start it: nobody says which port.
const peebee = async (dir, ...more) => {
  const p = spawn(bin, ['--data', join(tmp, dir), '--web', ours, ...more], { stdio: ['ignore', 'ignore', 'pipe'] }), s = { log: '', url: '' }, gone = new Promise(r => p.on('exit', r)); running.add(p); gone.then(() => running.delete(p))
  p.stderr.on('data', d => { s.log += d; s.url ||= /^peebee: http:\/\/localhost:(\d+)$/m.exec(s.log)?.[1] ?? '' }); await until('Peebee', () => s.url || p.exitCode !== null, 20000); assert.ok(s.url, s.log)
  s.port = +s.url; s.url = `http://127.0.0.1:${s.port}`; s.stop = () => { p.kill('SIGTERM'); return gone }; return s
}
// Jellyfin comes with its own web client here, as at home.
process.env.PEEBEE_WEB = theirs
const jf = new Server(); jf.dir = join(tmp, 'jellyfin'); jf.port = 8096; jf.url = 'http://127.0.0.1:8096'; jf.public = true
// clients.mjs is about one client at a time, so it is loaded once for each.
const driver = async kind => { process.env.CLIENT = kind; const d = await import(`./clients.mjs?${kind}`); assert.equal(d.CLIENT, kind); return d }, web = await driver('web'), native = await driver('native')
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright')

let pb, browser
try {
  if (await fetch(jf.url).then(() => true, () => false)) throw Error('something is running on port 8096 already')
  await jf.start(); pb = await peebee('peebee', '--public'); assert.equal(pb.port, 8097, pb.log); assert.match(pb.log, /8096 is taken by Jellyfin/)
  const admins = {}; for (const [name, s] of [['jellyfin', jf], ['peebee', pb]]) { await finishSetup(s.url); admins[name] = await new Api(s.url, 'admin').as('admin'); await fillLibraries(admins[name]) }
  ok('both run, at 8096 and 8097')
  // In whatever order they are started again. Peebee must not take Jellyfin's place while that is away.
  await pb.stop(); await jf.stop(); pb = await peebee('peebee', '--public'); assert.equal(pb.port, 8097); await jf.start(); assert.equal((await fetch(`${jf.url}/web/`)).status, 200)
  await until('Jellyfin to be found', async () => (await lookFor())[0]?.Address.endsWith(':8096'), 20000); await Promise.all([jf.stop(), pb.stop()]); await Promise.all([jf.start(), peebee('peebee', '--public').then(s => { pb = s })]); assert.equal(pb.port, 8097); ok('and after every restart')

  /// What each server knows of its own films. An app must only ever change the one it is signed in to.
  const know = async name => Object.fromEntries((await admins[name].movies()).Items.map(i => [i.Name, [i.UserData.Played, Math.floor(i.UserData.PlaybackPositionTicks / 1e7)]]))
  const forget = async () => { for (const a of Object.values(admins)) for (const i of (await a.movies()).Items) { await a.watched(i.Id); await a.watched(i.Id, false) } }
  const landed = async (name, what) => {
    const other = name === 'peebee' ? 'jellyfin' : 'peebee', film = async n => { const m = await admins[name].movie(n); return m.UserData }
    await until(`${name} to know`, async () => (await film('Blue Reef')).Played && (await film('Long Drift')).PlaybackPositionTicks > 25e7, 10000); assert.ok(Object.values(await know(other)).every(([played, at]) => !played && !at), `${other} heard of it too`); ok(what)
  }

  /// Our own clients, by the same steps.
  const own = async (kind, name, url) => {
    await forget(); const person = new kind.Person(url), app = await person.open()
    try {
      if (kind.CLIENT === 'native') {
        // Both are on this computer, so typing its name isn't enough.
        await app.fill('Server', 'localhost'); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Choose a server')
        await app.click((await app.buttons()).find(b => name === 'peebee' ? b === 'Peebee, localhost:8097' : b.endsWith(', localhost:8096')), 'button')
      } else { await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button') }
      await app.click('Movies', 'button'); await app.see('Movies', { role: 'heading' }); await app.click('Blue Reef', 'button'); await app.click('Mark watched', 'button'); await app.see('Mark unwatched', { role: 'button' }); await app.click('Back', 'button')
      await app.click('Long Drift', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 30000 }); await until('the film to move', async () => (await app.position()) > 0.5, 20000)
      // Nobody keeps a place in the first few seconds.
      for (const to of [10, 20, 30, 40]) { await app.click('Forward 10 seconds', 'button'); await until('the jump', async () => (await app.position()) >= to, 10000) }
      const at = await app.position(); await until('it to go on', async () => (await app.position()) > at, 10000); await app.click('Back', 'button'); await app.check()
      await landed(name, `our ${kind.CLIENT === 'web' ? 'web client' : 'Linux client'} with ${name}`)
    } catch (e) { await app.screenshot(`/tmp/side-${kind.CLIENT}-${name}.png`).catch(() => {}); throw e } finally { await person.leave() }
  }
  await own(web, 'peebee', pb.url); await own(web, 'jellyfin', await openDoor(jf.url, ours)); await own(native, 'peebee', pb.url); await own(native, 'jellyfin', jf.url)

  // Jellyfin's web client, in one browser that also has ours open. Cookies are shared between ports.
  browser = await chromium.launchPersistentContext(join(tmp, 'browser'), { channel: process.env.CHROME_CHANNEL ?? 'chrome', headless: true, viewport: { width: 1280, height: 720 }, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
  const card = (page, name) => page.locator('.card:visible', { hasText: name }).first(), enter = async (page, url) => {
    page.setDefaultTimeout(20000); await page.goto(`${url}/web/`); const box = page.locator('#txtManualName'), manual = page.locator('.btnManual:visible'); await Promise.race([box.waitFor(), manual.waitFor()]); await sleep(800); if (await manual.isVisible()) await manual.click()
    await box.fill(USER); await page.locator('#txtManualPassword').fill(PASS); await page.locator('.manualLoginForm button[type=submit]').click(); await card(page, 'Movies').waitFor()
  }
  const pages = {}
  for (const [name, url] of [['jellyfin', jf.url], ['peebee', await openDoor(pb.url, theirs)]]) {
    await forget(); const page = pages[name] = await browser.newPage(); await enter(page, url); const open = async n => { await page.goto(`${url}/web/#/details?id=${(await admins[name].movie(n)).Id}`); await page.locator('.itemName:visible, h1:visible', { hasText: n }).first().waitFor(); await sleep(1500) }
    const at = () => page.evaluate(() => { const v = document.querySelector('video'); return v?.videoWidth ? v.currentTime : -1 })
    await card(page, 'Movies').click(); await card(page, 'Red Tide').waitFor(); await open('Blue Reef'); await page.locator('.btnPlaystate:visible').first().click(); await sleep(500)
    await open('Long Drift'); await page.locator('.btnPlay:visible').first().click(); await until('the film to move', async () => await at() > 0.5, 20000); await page.keyboard.press('ArrowRight'); await sleep(500); await page.keyboard.press('ArrowRight'); await until('the jump', async () => await at() > 25, 10000); const from = await at(); await until('it to go on', async () => await at() > from, 10000)
    await page.goBack(); await until('the player to close', async () => await at() < 0, 8000); await landed(name, `Jellyfin's web client with ${name}`)
  }

  // Three web clients, one browser, one host name.
  const mine = await browser.newPage(), button = n => mine.getByRole('button', { name: n, exact: true }).first(); // Ours draws its buttons itself, so a click goes to the place and not to the element.
  const press = async n => { const b = await button(n).boundingBox(); await mine.mouse.click(b.x + b.width / 2, b.y + b.height / 2) };
  const sign = async () => { for (const [n, text] of [['Name', USER], ['Password', PASS]]) { await mine.getByRole('textbox', { name: n, exact: true }).click(); await mine.keyboard.press('Control+a'); await mine.keyboard.type(text) } await mine.keyboard.press('Enter'); await button('Movies').waitFor() }
  await mine.goto(`${pb.url}/web/index.html`); await sign()
  const home = { jellyfin: () => pages.jellyfin.goto(`${jf.url}/web/#/home`).then(() => pages.jellyfin.reload()).then(() => card(pages.jellyfin, 'Movies').waitFor()), ours: () => mine.reload().then(() => button('Movies').waitFor()) }
  await home.jellyfin(); await home.ours(); ok('both web clients stay signed in beside each other'); await press('Settings'); await button('Sign out').waitFor(); await press('Sign out'); await button('Sign in').waitFor(); await home.jellyfin(); ok("signing out of ours leaves Jellyfin's alone")
  await sign()
  const p = pages.jellyfin; await sleep(1500); await p.locator('header button:visible, .headerUserButton:visible').last().click(); await sleep(500); await p.locator('li:visible, a:visible, button:visible', { hasText: /sign out/i }).first().click(); await p.locator('#txtManualName, .btnManual').first().waitFor(); await home.ours(); ok('and the other way round')

  // Moving in. While Jellyfin runs, what it did last may not be in its database yet.
  await admins.jellyfin.watched((await admins.jellyfin.movie('Red Tide')).Id); await pb.stop(); await assert.rejects(peebee('moved', '--jellyfin', join(jf.dir, 'data')), /Jellyfin is still running/); assert.equal((await admins.jellyfin.get('/Users/Me')).status, 200); ok('nobody moves in while Jellyfin runs')
  await jf.stop(); const moved = await peebee('moved', '--jellyfin', join(jf.dir, 'data'), '--port', '8097'); await jf.start()
  const same = new Api(moved.url, 'admin', admins.jellyfin.token, admins.jellyfin.userId); await until('the film', async () => (await same.movie('Red Tide')).UserData.Played, 20000); assert.equal((await admins.jellyfin.state((await admins.jellyfin.movie('Red Tide')).Id)).Played, true)
  const id = async s => (await (await fetch(`${s.url}/System/Info/Public`)).json()).Id; assert.equal(await id(moved), await id(jf)); ok('and afterwards both run, with everything in both')
  // They have the same ID now, and are two servers all the same.
  const person = new native.Person(''), app = await person.open()
  try {
    await until('both in the list', async () => { const all = await app.buttons(); return all.includes('Peebee, localhost:8097') && all.some(b => b.endsWith(', localhost:8096')) }, 10000)
    ok('our Linux client lists them as two')
    const choose = async port => app.click(await until('the server on ' + port, async () => (await app.buttons()).find(b => !b.startsWith('Remove ') && b.endsWith(', localhost:' + port)), 10000), 'button')
    const signIn = async () => { await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Movies', { role: 'button' }) }
    const list = async port => {
      await app.click('Settings', 'button')
      await app.see('http://localhost:' + port)
      await app.click('Switch server', 'button')
      await app.see('Saved servers')
    }
    await choose(8097); await signIn(); await list(8097)
    await choose(8096); await signIn(); await list(8096)
    for (const port of [8097, 8096]) {
      const all = (await app.buttons()).filter(b => b.endsWith(', localhost:' + port))
      assert.equal(all.length, 2); assert.equal(all.filter(b => b.startsWith('Remove ')).length, 1)
      await choose(port); await app.see('Movies', { role: 'button' }); await list(port)
    }
    ok('both are saved once and switching in either direction needs no password')
    await moved.stop(); await choose(8097); await app.see("Can't reach the server", { ms: 15000 })
    ok('when Peebee goes away, its sign-in does not move to the other server with the same ID')
  } finally { await person.leave() }
} finally { await browser?.close().catch(() => {}); for (const p of running) p.kill('SIGKILL'); if (jf.proc?.exitCode === null) { jf.proc.kill('SIGTERM'); await jf.exited } rmSync(tmp, { recursive: true, force: true }) }
process.exit(0)
