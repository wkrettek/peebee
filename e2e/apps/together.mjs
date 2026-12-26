// Two people watch together in Jellyfin's own web client, each in a browser of their own.
//   TARGET=peebee|jellyfin node e2e/apps/together.mjs
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openDoor } from './door.mjs'
import { readyServer, USER, PASS, sleep, until } from '../lib.mjs'

const { server, admin } = await readyServer(), url = await openDoor(server.url, join(dirname(process.env.JELLYFIN ?? ''), 'jellyfin-web'), () => {})
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? 'playwright'), homes = []
await admin.post('/Users/New', { Name: 'marlin', Password: 'marlin-Pass' })
async function enter(name, pass) {
  const home = mkdtempSync(join(tmpdir(), 'together-')); homes.push(home)
  const ctx = await chromium.launchPersistentContext(home, { channel: process.env.CHROME_CHANNEL ?? 'chrome', headless: true, viewport: { width: 1280, height: 720 }, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
  const page = ctx.pages()[0] ?? await ctx.newPage(); page.setDefaultTimeout(15000); await page.goto(`${url}/web/`)
  const box = page.locator('#txtManualName'), manual = page.locator('.btnManual:visible'); await Promise.race([box.waitFor(), manual.waitFor()]); await sleep(800); if (await manual.isVisible()) await manual.click()
  await box.fill(name); await page.locator('#txtManualPassword').fill(pass); await page.locator('.manualLoginForm button[type=submit]').click(); await page.locator('.card:visible', { hasText: 'Movies' }).first().waitFor()
  return { ctx, page, film: () => page.evaluate(() => { const v = document.querySelector('video'); return v?.videoWidth ? { at: v.currentTime, now: Date.now(), paused: v.paused } : null }) }
}
const group = async () => (await admin.get('/SyncPlay/List')).json[0]
const menu = async (who, text) => { await who.page.locator('button[title*="SyncPlay"]:visible, button[aria-label*="SyncPlay"]:visible').first().click(); const row = who.page.locator('[role=menuitem]:visible, .MuiMenu-list li:visible').filter({ hasText: text }).first(); await row.waitFor(); return row }
let failed = false, a, b
/// Where both are, once `is` says that they are where they should be, and how many seconds lie between them.
const both = async (what, is) => { let x, y; await until(what, async () => { [x, y] = await Promise.all([a.film(), b.film()]); return x && y && is(x) && is(y) }, 25000); await sleep(2000); [x, y] = await Promise.all([a.film(), b.film()]); const apart = Math.abs(x.at - y.at - (x.paused ? 0 : (x.now - y.now) / 1000)); if (apart > 0.25) throw Error(`${apart.toFixed(3)} s apart`); return `at ${y.at.toFixed(1)} s, ${apart.toFixed(3)} s apart` }
async function part(name, fn) { try { console.log(`ok    ${name}: ${await fn() ?? ''}`) } catch (e) { failed = true; console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}`) } }
await part('sign in', async () => { a = await enter(USER, PASS); b = await enter('marlin', 'marlin-Pass') })
await part('a group', async () => { await (await menu(a, /new group/i)).click(); await until('the group', group, 8000); await (await menu(b, USER)).locator('button').first().click(); await until('both in it', async () => (await group()).Participants.length === 2, 8000) })
await part('play', async () => { await a.page.goto(`${url}/web/#/details?id=${(await admin.movie('Long Drift')).Id}`); await a.page.locator('.btnPlay:visible').first().click(); return both('the film', f => !f.paused && f.at > 1) })
await part('the other one pauses', async () => { await b.page.keyboard.press('Space'); return both('the pause', f => f.paused) })
await part('go on', async () => { await a.page.keyboard.press('Space'); return both('the film', f => !f.paused) })
await part('the other one jumps', async () => { const { at } = await b.film(); await b.page.keyboard.press('ArrowRight'); await b.page.keyboard.press('ArrowRight'); return both('the jump', f => !f.paused && f.at > at + 20) })
await part('one closes the browser, and the other watches on', async () => { await b.ctx.close(); await until('the group to hear of it', async () => (await group()).Participants.length === 1, 8000); const { at } = await a.film(); await until('the film', async () => { const f = await a.film(); return !f.paused && f.at > at + 1 }, 15000) })
await a?.ctx.close(); await b?.ctx.close().catch(() => {}); for (const h of homes) rmSync(h, { recursive: true, force: true }); await server.close(); process.exit(failed ? 1 : 0)
