// Uses Jellyfin's own web client as a person would, and lists every call that didn't work.
//   TARGET=peebee|jellyfin node e2e/apps/web.mjs
// The client comes with real Jellyfin: tools/setup.sh reference. It is run, never read or copied.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { sup } from '../boxes.mjs'
import { openDoor } from './door.mjs'
import { readyServer, MEDIA, USER, PASS, addLibrary, scan, sleep, until } from '../lib.mjs'

const files = join(dirname(process.env.JELLYFIN ?? ''), 'jellyfin-web'), shots = process.env.E2E_SHOTS ?? '/tmp'
if (!existsSync(files)) throw Error('Jellyfin\'s web client is missing: run tools/setup.sh reference, then . ~/.peebee/env')
const { server, admin } = await readyServer(), calls = []
let step = 'start'
const url = await openDoor(server.url, files, call => { call.step = step; calls.push(call) })
const home = mkdtempSync(join(tmpdir(), 'jfweb-'))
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
  await shot(name.replaceAll(/[ /]/g, '-')).catch(() => {})
}
const card = name => page.locator(`.card:visible`, { hasText: name }).first()
const video = () => page.evaluate(() => { const v = document.querySelector('video'); return v ? { at: v.currentTime, w: v.videoWidth, paused: v.paused, error: v.error?.message } : null })
const moving = async () => { let a; await until('the film to move', async () => { const v = await video(); if (!v?.w) return false; if (a === undefined) { a = v.at; return false } return v.at > a + 0.3 }, 20000); return `at ${(await video()).at.toFixed(1)} s` }
const open = async id => { await page.goto(`${url}/web/#/details?id=${id}`); await page.locator('.itemName:visible, h1:visible').first().waitFor(); await sleep(1500) }
const play = async (sel = '.btnPlay:visible') => { await page.locator(sel).first().click(); return moving() }
const leave = async () => { await page.goBack(); await until('the player to close', async () => !(await video())?.w, 8000); await sleep(800) }

// So that there is a next one.
await admin.watched((await admin.episodes())[0].Id)
await part('sign in', async () => {
  await page.goto(`${url}/web/`)
  const box = page.locator('#txtManualName'); const manual = page.locator('.btnManual:visible')
  await Promise.race([box.waitFor(), manual.waitFor()]); await sleep(800); if (await manual.isVisible()) await manual.click()
  await box.fill(USER); await page.locator('#txtManualPassword').fill(PASS); await page.locator('.manualLoginForm button[type=submit]').click()
  await card('Movies').waitFor()
})
await part('sign in with a code', async () => {
  // Another device shows the code, and this one, which is signed in, confirms it.
  const other = mkdtempSync(join(tmpdir(), 'jfweb-')), tv = await chromium.launchPersistentContext(other, { channel: process.env.CHROME_CHANNEL ?? 'chrome', headless: true, args: ['--no-sandbox'] })
  try {
    const its = tv.pages()[0] ?? await tv.newPage(); await its.goto(`${url}/web/`); await its.getByRole('button', { name: 'Use Quick Connect' }).click()
    const code = await until('the code', async () => (await its.locator('.dialog:visible').innerText()).replace(/\s/g, '').match(/\d{6}/)?.[0], 15000)
    await page.goto(`${url}/web/#/quickconnect`); await page.locator('#txtQuickConnectCode').fill(code); await page.getByRole('button', { name: 'Authorize' }).click()
    await its.locator('.card:visible', { hasText: 'Movies' }).first().waitFor({ timeout: 20000 })
  } finally { await tv.close(); rmSync(other, { recursive: true, force: true }); await page.goto(`${url}/web/#/home`); await card('Movies').waitFor() }
})
await part('home', async () => { await page.locator('h2:visible', { hasText: 'Next Up' }).first().waitFor(); return (await page.locator('h2:visible').allInnerTexts()).join(', ') })
await part('films', async () => { await card('Movies').click(); await card('Red Tide').waitFor(); await sleep(1000); return `${await page.locator('.card:visible').count()} cards` })
await part('told by another app', async () => {
  // This browser is the television, and a telephone tells it what to do.
  const film = await admin.movie('Long Drift'), me = await until('the television can be told', async () => (await admin.get(`/Sessions?controllableByUserId=${admin.userId}`)).json[0], 15000), tell = async (path, body) => { const r = await admin.post(`/Sessions/${me.Id}${path}`, body); if (r.status !== 204) throw Error(`${path}: ${r.status}`) }
  await tell('/Message', { Header: 'Kitchen', Text: 'Dinner is ready', TimeoutMs: 4000 }); await page.getByText('Dinner is ready').waitFor()
  await tell(`/Playing?playCommand=PlayNow&itemIds=${film.Id}`); await moving()
  await tell('/Playing/Pause'); await until('the pause', async () => (await video()).paused); await tell('/Playing/Seek?seekPositionTicks=100000000'); await until('the jump', async () => Math.abs((await video()).at - 10) < 1); await tell('/Playing/Unpause'); await until('it goes on', async () => !(await video()).paused)
  await tell('/Playing/Stop'); await until('the player to close', async () => !(await video())?.w, 8000); await page.goto(`${url}/web/#/home`); await card('Movies').waitFor(); return 'a message, play, pause, jump, go on, stop'
})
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
await part('a show', async () => { const s = (await admin.items('recursive=true&includeItemTypes=Series')).Items[0]; await open(s.Id); await page.getByText('Season 1').first().waitFor(); await page.locator('.cardText:visible a, a.cardText:visible, .cardText:visible button', { hasText: 'Season 1' }).first().click(); await page.locator('.listItem:visible', { hasText: 'Fin Tales S01E02' }).first().waitFor(); return (await page.locator('.listItem:visible, .card:visible').count()) + ' rows' })
await part('search', async () => { await page.goto(`${url}/web/#/search`); await page.locator('input:visible').first().fill('tide'); await card('Red Tide').waitFor() })
const pop = page.locator('.MuiPopover-paper:visible'), cards = async () => { await sleep(1200); return (await page.locator('.card:visible .cardText-first').allInnerTexts()).map(t => t.trim()).join(', ') }
await part('sort and filter', async () => {
  await page.goto(`${url}/web/#/home`); await card('Movies').click(); await card('Red Tide').waitFor(); await page.locator('button[title=Sort]:visible').first().click(); await pop.getByRole('menuitem', { name: 'Release Date', exact: true }).click(); await page.keyboard.press('Escape')
  const all = await cards(); if (!/^A Green Sea.*Long Drift.*Red Tide.*Deep Trench/.test(all)) throw Error(all)
  await page.locator('button[title=Filter]:visible').first().click(); await pop.locator('.MuiAccordionSummary-root', { hasText: 'Years' }).click(); await pop.locator('label:visible', { hasText: '2010' }).click(); const one = await cards(); if (!/^Long Drift[^,]*$/.test(one)) throw Error(one)
  // A show has the languages of its episodes.
  await page.keyboard.press('Escape'); await page.goto(`${url}/web/#/home`); await card('Shows').click(); await card('Fin Tales').waitFor(); await page.locator('button[title=Filter]:visible').first().click()
  await pop.locator('.MuiAccordionSummary-root', { hasText: 'Audio languages' }).click(); await pop.locator('label:visible', { hasText: 'Undetermined' }).click(); const show = await cards(); await page.keyboard.press('Escape'); if (show !== 'Fin Tales') throw Error(`no show: ${show}`)
})
const now = async () => (await admin.get('/Sessions')).json.find(s => s.NowPlayingItem), last = names => page.locator('.actionSheet:visible button', names ? { hasText: names } : {}).last()
await part('the next episode by itself', async () => {
  const [one, two] = await admin.episodes(); await open(one.Id); await play(); await page.evaluate(() => { const v = document.querySelector('video'); v.currentTime = v.duration - 3 })
  await until('the next one', async () => (await now())?.NowPlayingItem.Id === two.Id, 30000); const r = await moving(); await leave(); return r
})
await part('quality, and subtitles as pictures', async () => {
  // Black and 6 Mbit/s, so that the box is all there is to see, and that there is something to save.
  const at = mkdtempSync(join(tmpdir(), 'jfweb-disc-')), dir = join(at, 'Disc (2001)'), box = join(at, 'box.sup'); mkdirSync(dir); writeFileSync(box, sup(1280, 720, [[1, 118, 400, 500, 480, 80]]))
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=1280x720:r=24:d=120', '-f', 'lavfi', '-i', 'sine=d=120', '-i', box, '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '6M', '-minrate', '6M', '-maxrate', '6M', '-bufsize', '6M', '-x264-params', 'nal-hrd=cbr', '-g', '48', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'copy', '-disposition:s:0', '0', join(dir, 'Disc (2001).mkv')])
  try {
    await addLibrary(admin, 'Discs', 'movies', at); const find = async () => (await admin.movies()).Items.find(i => i.Name.startsWith('Disc')); await scan(admin, 'the disc', async () => (await find())?.RunTimeTicks > 0)
    await open((await find()).Id); await play(); const menu = async (button, what) => { await page.mouse.move(600, 300); await page.mouse.move(640, 360); await page.locator(`${button}:visible`).first().click(); await last(what).click(); await sleep(500) }
    // Where the box is, in a window as large as the film.
    const lit = async () => { await page.mouse.move(5, 300); const f = join(at, 'seen.png'); await page.screenshot({ path: f }); const b = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'format=gray,crop=440:50:420:515,scale=1:1:flags=area', '-f', 'rawvideo', '-']); return b[0] > 180 }
    if (await lit()) throw Error('there is a subtitle already'); await menu('.btnSubtitles'); await until('the box', lit, 25000); await moving()
    await menu('.btnVideoOsdSettings', 'Quality'); await last('420 kbps').click(); await until('a smaller picture', async () => { const v = await video(); return v?.w > 0 && v.w < 1280 && (await now())?.PlayState.PlayMethod === 'Transcode' }, 25000); const r = await moving(); await until('the box again', lit, 15000); const { w } = await video(); await leave(); return `${w} wide, ${r}`
  } finally { await page.goto(`${url}/web/#/home`); await admin.del('/Library/VirtualFolders?name=Discs'); rmSync(at, { recursive: true, force: true }) }
})
await part('the server goes away while a film plays', async () => {
  await open((await admin.movie('Long Drift')).Id); await play(); await server.restart(); await moving(); await page.evaluate(() => { document.querySelector('video').currentTime = 250 }); const r = await moving(); if ((await video()).at < 250) throw Error(r); await leave(); await page.goto(`${url}/web/#/home`); await page.reload(); await card('Movies').waitFor(); return r
})
// The client keeps the libraries that it knows for a while.
const shelf = async n => { await page.goto(`${url}/web/#/home`); await until(n, async () => { await page.reload(); await card('Movies').waitFor(); await sleep(1500); return card(n).isVisible() }); await card(n).click() }
await part('a playlist', async () => {
  // As someone would make one: from the menu of a film.
  await open((await admin.movie('Red Tide')).Id); await page.locator('.btnMoreCommands:visible').first().click(); await page.locator('.actionSheet:visible button', { hasText: 'Add to playlist' }).click()
  await page.locator('#txtNewPlaylistName:visible').fill('For Sunday'); await page.locator('.dialog:visible button[type=submit]').first().click()
  const made = async () => (await admin.items('recursive=true&includeItemTypes=Playlist')).Items[0]; await until('the playlist', made)
  // The page goes there by itself, a moment later.
  const { Id } = await made(); await page.waitForURL(u => u.href.includes(Id)); await admin.post(`/Playlists/${Id}/Items?ids=${(await admin.movie('Long Drift')).Id}`)
  await shelf('Playlists'); await card('For Sunday').waitFor(); await open(Id); await page.locator('.listItem:visible', { hasText: 'Long Drift' }).first().waitFor(); const r = await play(); await leave(); return r
})
await part('a collection', async () => {
  // Jellyfin looks for the name on the internet, so it is one that nothing has.
  await admin.post(`/Collections?name=Our%20deep%20ones&ids=${(await admin.movie('Deep Trench')).Id}`); await shelf('Collections')
  await page.locator('.cardText:visible', { hasText: 'Our deep ones' }).first().click(); await page.locator('h1:visible, .itemName:visible', { hasText: 'Our deep ones' }).first().waitFor(); await card('Deep Trench').waitFor()
})
await part('change a film', async () => {
  const id = (await admin.movie('Blue Reef')).Id; await open(id); await page.locator('.btnMoreCommands:visible').first().click(); await page.locator('.actionSheet:visible button', { hasText: 'Edit metadata' }).click()
  // The dialog fills itself in a moment later.
  await until('the old name', async () => (await page.locator('#txtName:visible').inputValue()).startsWith('Blue Reef')); await page.locator('#txtName:visible').fill('Green Reef'); await page.locator('#txtOverview:visible').fill('It changed.'); await page.locator('.dialog:visible .btnSave:visible, .formDialogFooter:visible button[type=submit]').first().click()
  await until('the new name', async () => { const i = await admin.item(id); return i.Name === 'Green Reef' && i.Overview === 'It changed.' })
})
await part('download a film', async () => {
  await open((await admin.movie('Red Tide')).Id); const saved = page.waitForEvent('download'); await page.locator('.btnMoreCommands:visible').first().click(); await page.locator('.actionSheet:visible button', { hasText: /^\s*Download/ }).first().click()
  const d = await saved; if (d.suggestedFilename() !== 'Red Tide (2019).mp4') throw Error(d.suggestedFilename()); const e = await d.failure(); if (e) throw Error(e)
})
await part('dashboard', async () => { await page.goto(`${url}/web/#/dashboard`); await sleep(3000); return (await page.locator('h1:visible, h2:visible, h3:visible').allInnerTexts()).slice(0, 8).join(', ') })
await part('dashboard libraries', async () => { await page.goto(`${url}/web/#/dashboard/libraries`); await sleep(2500); return (await page.locator('.card:visible, .cardText:visible').allInnerTexts()).slice(0, 6).join(', ').replace(/\s+/g, ' ') })
await part('dashboard users', async () => { await page.goto(`${url}/web/#/dashboard/users`); await sleep(2500); await page.getByText(USER).first().waitFor() })
// These were blank until the server had settings.
for (const [at, says] of [['settings', 'Server name'], ['branding', 'Login disclaimer'], ['libraries/display', 'Date added'], ['libraries/metadata', 'United States'], ['libraries/nfo', 'NFO Settings'], ['playback/transcoding', 'Hardware acceleration'], ['playback/resume', 'Minimum resume percentage'], ['playback/streaming', 'bitrate limit'], ['playback/trickplay', 'Trickplay'], ['libraries', 'Add Media Library'], ['tasks', 'Scan Media Library'], ['activity', 'is downloading Red Tide'], ['devices', 'Jellyfin Web'], ['keys', 'New API Key'], ['logs', '.log'], ['networking', 'HTTP port'], ['plugins', 'Plugins']]) await part(`dashboard ${at}`, async () => { await page.goto(`${url}/web/#/dashboard/${at}`); await page.getByText(says).filter({ visible: true }).first().waitFor() })
await part('run a task', async () => { await page.goto(`${url}/web/#/dashboard/tasks`); const was = (await admin.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshLibrary').LastExecutionResult.StartTimeUtc; await page.getByText('Scan Media Library').first().hover(); await page.locator('li:visible', { hasText: 'Scan Media Library' }).getByRole('button').last().click(); await until('the scan', async () => (await admin.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshLibrary').LastExecutionResult.StartTimeUtc > was, 10000) })
await part('save a setting', async () => { await page.goto(`${url}/web/#/dashboard/playback/resume`); const box = page.locator('input:visible').nth(1); await box.waitFor(); await box.fill('85'); await page.getByRole('button', { name: 'Save' }).click(); await until('the server to know', async () => (await admin.get('/System/Configuration')).json.MaxResumePct === 85, 5000) })
await part('a backup, and back to it', async () => {
  const dialog = page.locator('[role=dialog]:visible'), press = async (where, name) => { await where.getByRole('button', { name, exact: true }).last().click() }, users = async () => (await admin.get('/Users')).json.map(u => u.Name)
  // The server made one by itself when it came back, further up. The newest comes first.
  const many = async () => (await admin.get('/Backup')).json.length, was = await many()
  await page.goto(`${url}/web/#/dashboard/backups`); await press(page, 'Create Backup'); await press(dialog, 'Create'); await until('the backup', async () => await many() > was, 15000); await until('the dialogs to go', async () => await dialog.count() === 0)
  await admin.post('/Users/New', { Name: 'late', Password: 'late-Pass1' }); await page.getByRole('button', { name: 'Restore', exact: true }).first().click(); await press(dialog, 'Restore'); await until('the user to be gone', async () => !(await users().catch(() => ['late'])).includes('late'), 30000)
})
await part('restart', async () => {
  let gone = false; const away = until('the server to go', async () => { const r = await fetch(`${server.url}/System/Ping`).catch(() => null); gone ||= r?.status !== 200; return gone || server.log.split('peebee: begins anew').length > 2 }, 20000)
  await page.goto(`${url}/web/#/dashboard`); await page.getByRole('button', { name: 'Restart', exact: true }).click(); await page.locator('[role=dialog]:visible').getByRole('button', { name: 'Restart', exact: true }).click().catch(() => {}); await away
  await until('the server to be back', async () => (await admin.get('/Users/Me').catch(() => null))?.status === 200, 30000); await page.goto(`${url}/web/#/home`); await card('Movies').waitFor({ timeout: 30000 })
})
await part('delete a film', async () => {
  const at = mkdtempSync(join(tmpdir(), 'jfweb-films-')), dir = join(at, 'Not wanted (2001)'), of = `${MEDIA}/movies/Red Tide (2019)/Red Tide (2019).mp4`; mkdirSync(dir); copyFileSync(of, join(dir, 'Not wanted (2001).mp4'))
  try {
    await addLibrary(admin, 'Old', 'movies', at); const find = async () => (await admin.movies()).Items.find(i => i.Name.startsWith('Not wanted')); await scan(admin, 'the copy', async () => (await find())?.RunTimeTicks > 0); const { Id } = await find(); await open(Id)
    await page.locator('.btnMoreCommands:visible').first().click(); await page.locator('.actionSheet:visible button', { hasText: 'Delete' }).last().click(); await page.locator('.dialog:visible button, .dialogContainer:visible button', { hasText: 'Delete' }).last().click()
    await until('the film to go', async () => !existsSync(dir) && !await find()); if (!existsSync(of)) throw Error('the wrong one went')
    // The page goes back to the library, which is about to go as well.
    await page.waitForURL(u => !u.href.includes(Id))
    await page.goto(`${url}/web/#/home`); await card('Movies').waitFor()
  } finally { await admin.del('/Library/VirtualFolders?name=Old'); rmSync(at, { recursive: true, force: true }) }
})
await part('settings', async () => { await page.goto(`${url}/web/#/mypreferencesmenu`); await sleep(2000) })
await part('sign out', async () => { await page.goto(`${url}/web/#/home`); await sleep(2000); await page.locator('header button:visible, .headerUserButton:visible').last().click(); await sleep(500); await page.locator('li:visible, a:visible, button:visible', { hasText: /sign out/i }).first().click(); await page.locator('#txtManualName, .btnManual').first().waitFor() })

// What isn't there yet is 404. With these we took the client for a fool, or broke. A server that is starting says 503.
const bad = [...new Set(calls.filter(c => (c.status === 400 || c.status >= 500) && !(c.status === 503 && c.step.startsWith('the server goes away'))).map(c => `${c.status} ${c.method} ${c.url}`))]; if (bad.length) results.push(`FAIL  calls: ${bad.join(', ')}`)
console.log(results.join('\n')); process.exitCode = results.some(r => r.startsWith('FAIL')) ? 1 : 0
const seen = new Map()
for (const c of calls) { if (c.status > 0 && c.status < 400) continue; const k = `${c.status} ${c.method} ${c.url.split('?')[0].replace(/[0-9a-f]{32}|[0-9a-f-]{36}/g, 'ID')}`; const e = seen.get(k) ?? { n: 0, steps: new Set(), c }; e.n++; e.steps.add(c.step); seen.set(k, e) }
console.log(`\n${calls.length} calls. Those that failed:`); for (const [k, e] of seen) console.log(`${k}  x${e.n}  (${[...e.steps].join(', ')})  ${process.env.LONG ? e.c.url + ' ' + e.c.body : ''}`)
console.log('\nWhat the page complained of:'); for (const [m, n] of said.reduce((a, m) => a.set(m, (a.get(m) ?? 0) + 1), new Map())) console.log(`x${n} ${m}`)
await ctx.close(); rmSync(home, { recursive: true, force: true }); await server.close(); process.exit()
