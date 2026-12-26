// MOVE-1, MOVE-2, MOVE-5310. Keep both web apps at their own addresses while the server changes under them.
// Like e2e/run.sh move, with a browser and both web clients. No credentials are filled in after the first visit.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDoor } from './apps/door.mjs'
import { Person } from './clients.mjs'
import { PASS, TARGET, USER, readyServer, until } from './lib.mjs'

assert.equal(TARGET, 'jellyfin', 'run it with e2e/run.sh swap')
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const bin = process.env.PEEBEE ?? join(root, 'build/peebee')
const web = join(root, 'build/web'), jellyfinWeb = join(dirname(process.env.JELLYFIN ?? ''), 'jellyfin-web')
for (const f of [bin, join(web, 'index.html'), join(jellyfinWeb, 'index.html')]) {
  assert.ok(existsSync(f), 'Missing ' + f + '. Build the server and web client and run tools/setup.sh reference.')
}
const { server, admin } = await readyServer()
const data = mkdtempSync(join(tmpdir(), 'peebee-swap-'))
let person, pb, exited, log = ''
try {
  const ours = await openDoor(server.url, web)
  const theirs = await openDoor(server.url, jellyfinWeb)
  // Different people, so playing in one app can't move the other's place.
  const name = 'guppy', password = 'guppy-Pass'
  assert.equal((await admin.post('/Users/New', { Name: name, Password: password })).status, 200)
  const viewer = await admin.as('viewer', name, password)
  const position = async who => (await who.movie('Long Drift')).UserData.PlaybackPositionTicks / 1e7
  const at = async seconds => {
    for (const [who, place] of [[admin, seconds], [viewer, seconds + 60]]) {
      await who.watchTo((await who.movie('Long Drift')).Id, place)
      await until('the place to be saved', async () => await position(who) === place)
    }
  }
  const show = await viewer.show(), episode = (await viewer.episodes())[1]
  await at(100)
  person = new Person(ours)
  const app = await person.open()
  await app.fill('Name', name)
  await app.fill('Password', password)
  await app.click('Sign in', 'button')
  await app.see('Long Drift', { role: 'button' })
  const page = await app.ctx.newPage()
  page.setDefaultTimeout(20000)
  await page.goto(theirs + '/web/')
  const box = page.locator('#txtManualName'), manual = page.locator('.btnManual:visible')
  await box.or(manual).first().waitFor()
  if (await manual.isVisible()) await manual.click()
  await box.fill(USER)
  await page.locator('#txtManualPassword').fill(PASS)
  await page.locator('.manualLoginForm button[type=submit]').click()
  const card = page.locator('.card:visible', { hasText: 'Long Drift' }).first()
  await card.waitFor()
  console.log('✔ both web clients signed in to Jellyfin')

  // Leave the tabs open but away from the server. A reload must fetch the new server's state.
  const away = () => Promise.all([page.goto('about:blank'), app.page.goto('about:blank')])
  const resume = async seconds => {
    await app.page.goto(ours + '/web/index.html')
    await app.click('Long Drift', 'button')
    const start = seconds + 60
    await app.click(`Resume from ${Math.floor(start / 60)}:${String(start % 60).padStart(2, '0')}`, 'button')
    await app.see('Pause', { role: 'button', ms: 20000 })
    await until('Peebee to play from the saved place', async () => {
      const now = await app.position()
      return now > start && now < start + 5
    }, 10000)
    await app.click('Back', 'button')
    await app.check()
    await page.goto(theirs + '/web/')
    await card.click()
    // The centre of a Continue Watching card can start playback directly.
    const play = page.locator('.btnPlay:visible').first()
    await play.or(page.locator('video:visible')).first().waitFor()
    if (await play.isVisible()) await play.click()
    await page.waitForFunction(s => {
      const v = document.querySelector('video')
      return v?.videoWidth && !v.paused && v.currentTime > s + 0.3 && v.currentTime < s + 5
    }, seconds)
    await away()
  }
  await away()
  await server.stop()
  pb = spawn(bin, ['--data', data, '--port', String(server.port), '--jellyfin', join(server.dir, 'data')], { stdio: ['ignore', 'ignore', 'pipe'] })
  pb.stderr.on('data', d => { log += d })
  exited = once(pb, 'exit')
  await until('the imported film', async () => pb.exitCode !== null || pb.signalCode !== null ||
    (await position(admin) === 100 && await position(viewer) === 160), 30000)
  assert.equal(pb.exitCode, null, log)
  assert.equal(pb.signalCode, null, log)
  // The same problem affects the cards for the show and the next episode.
  assert.equal((await viewer.item(show.Id)).Id, (await viewer.show()).Id)
  assert.equal((await viewer.item(episode.Id)).Id, (await viewer.episodes())[1].Id)
  await resume(100)
  console.log('✔ Peebee kept both sign-ins and the place in the film')
  await at(200)
  await resume(200)
  pb.kill('SIGTERM')
  const [code, signal] = await exited
  assert.deepEqual([code, signal], [0, null], log)
  await server.start()
  await resume(100)
  console.log('✔ back in Jellyfin, both sign-ins still work and the later viewing stayed in Peebee')
} catch (error) {
  for (const [i, tab] of (person?.app?.ctx.pages() ?? []).entries()) {
    await tab.screenshot({ path: join(process.env.E2E_SHOTS ?? tmpdir(), 'swap-' + i + '.png') }).catch(() => {})
  }
  throw error
} finally {
  await person?.leave()
  if (pb?.exitCode === null && pb.signalCode === null) { pb.kill('SIGKILL'); await exited }
  await server.close()
  rmSync(data, { recursive: true, force: true })
}
