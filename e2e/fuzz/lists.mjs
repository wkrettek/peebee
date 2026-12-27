// A library with more films than an app asks for at first, and somebody impatient in our own Linux app: to the end, to the
// top, sorted and filtered another way, into a film and back, out and in again, while the server's answers come late, out of
// their order, or not at all. When the hands rest, the server is the judge: what is on the screen has to be a piece of its
// list without a gap, at the end that was pressed last, and End and Home have to lead to the very last and the very first.
//   e2e/run.sh lists [--for SECONDS] [--seed N] [--films N]
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
Object.assign(process.env, { CLIENT: 'native', TARGET: process.env.TARGET || 'peebee' })
const { Api, MEDIA, PASS, USER, addLibrary, finishSetup, plain, scan, sleep, until } = await import('../lib.mjs'), { Server } = await import('../server.mjs'), { Person } = await import('../clients.mjs')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60), films = option('films', 620); let state = seed
const below = n => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n) }, pick = a => a[below(a.length)]

const dir = mkdtempSync(join(tmpdir(), 'lists-')), clip = join(dir, 'clip.mp4'), BIRDS = ['Swan', 'Heron', 'Tern', 'Finch', 'Wren'], title = i => `${BIRDS[i % 5]} ${String(i * 7919 % 10007).padStart(5, '0')}`
copyFileSync(`${MEDIA}/movies/A Green Sea (2005)/A Green Sea (2005).mp4`, clip)
for (let i = 0; i < films; i++) { const d = join(dir, 'films', `${title(i)} (${1950 + i % 70})`); mkdirSync(d, { recursive: true }); linkSync(clip, join(d, `${title(i)} (${1950 + i % 70}).mp4`)) }
const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('lists'); await addLibrary(api, 'Films', 'movies', join(dir, 'films'))
await scan(api, 'the films', async () => { const r = await api.movies(); return r.Items.length === films && r.Items.every(i => i.RunTimeTicks) })
{ const all = (await api.movies()).Items; for (const [n, i] of all.entries()) { if (n % 2) await api.post(`/UserPlayedItems/${i.Id}`); if (n % 7 === 0) await api.post(`/UserFavoriteItems/${i.Id}`) } }

/// Answers to lists come late or not at all, everything else as it is.
let rough = false, open = 0; const asked = [], troubles = { late: 0, '502': 0, cut: 0 }
const door = createServer(async (q, r) => {
  const list = /^\/Items\?.*parentId=/i.test(q.url) && !/ids=/i.test(q.url); if (list) { asked.push(q.url); open++; r.on('close', () => open--) }
  const chance = list && rough ? below(12) : -1; if (chance === 0) { troubles.cut++; return q.socket.destroy() } if (chance === 1) { troubles[502]++; q.resume(); r.writeHead(502); return r.end() }
  if (chance > 1) { troubles.late++; await sleep(below(1500)) }
  const u = new URL(server.url), up = request({ hostname: u.hostname, port: u.port, method: q.method, path: q.url, headers: q.headers, agent: false }, a => { r.writeHead(a.statusCode, a.headers); a.pipe(r) }); up.on('error', () => r.destroy()); r.on('close', () => up.destroy()); q.pipe(up)
})
await new Promise(y => door.listen(0, '127.0.0.1', y))
const person = new Person(`http://127.0.0.1:${door.address().port}`), app = await person.open(); await app.manage?.(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.see('Sort: Name', { role: 'button' })

let rounds = 0, faults = 0, aimed = 'home', before, order = ['Name', false], again = 0; const did = []
const fault = async (what, more = '') => { faults++; console.log(`✖ round ${rounds}: ${what} ${more}\n    after ${did.slice(-14).join(', ')}\n    asked ${asked.slice(-4).map(p => p.replace(/[0-9a-f]{32}/g, '*').replace(/^.*Video,MusicVideo/, '')).join('  ')}`); await app.screenshot?.(join(import.meta.dirname, '../../shots', `lists-${seed}-${rounds}.png`)).catch(() => {}) }
const BIRD = new RegExp(`^(${BIRDS.join('|')}) \\d{5}`)
/// The films on the screen, line by line.
const shown = async () => { const { height } = await app.size(); return (await app.controls()).filter(c => c.role === 'button' && BIRD.test(c.name) && c.y < height && c.y + c.h > 0).sort((a, b) => Math.abs(a.y - b.y) > 5 ? a.y - b.y : a.x - b.x).map(c => BIRD.exec(c.name)[0]) }
const LABELS = { Name: ['A to Z', 'Z to A'], 'Date added': ['Newest first', 'Oldest first'], 'Release date': ['Newest first', 'Oldest first'], Length: ['Shortest first', 'Longest first'], 'Last watched': ['Latest first', 'Longest ago first'], Random: [] }
const top = async () => { await app.key('Home'); await until('the top', sortButton, 8000) }
const sortButton = async () => (await app.controls()).find(c => c.role === 'button' && /^Sort: /.test(c.name))
const HANDS = {
  end: async () => { await app.key('End'); aimed = 'end' }, home: async () => { await app.key('Home'); aimed = 'home' }, down: async () => { await app.key('Page_Down'); aimed = '' },
  sort: async () => { const b = await sortButton(); if (!b) return HANDS.home(); await app.click(b.name, 'button'); const by = pick(Object.keys(LABELS)); await app.click(by, 'button'); const ways = LABELS[by]; let other = false; if (ways.length && below(2)) { await app.click(ways[1], 'button'); other = true } order = [by, other]; const now = await sortButton(); if (now) await app.click(now.name, 'button'); aimed = 'home'; did.push(by) },
  filter: async () => { const b = (await app.controls()).find(c => c.role === 'button' && /^Filter/.test(c.name)); if (!b) return HANDS.home(); await app.click(b.name, 'button'); const what = pick(['Watched', 'Unwatched', 'Favourites']); if (await app.find(what, 'button')) { await app.click(what, 'button'); did.push(what); aimed = 'home' } const now = (await app.controls()).find(c => c.role === 'button' && /^Filter/.test(c.name)); if (now) await app.click(now.name, 'button') },
  // The list may move under the hand, which then meets another film, or none. A film out of a list before this one isn't looked for.
  film: async () => { const { height } = await app.size(), all = (await app.controls()).filter(c => c.role === 'button' && BIRD.test(c.name) && c.y + c.h / 2 > 5 && c.y + c.h / 2 < height - 5); if (!all.length) return; const c = pick(all), still = open === 0; before = await shown(); await app.clickAt(Math.round(c.x + c.w / 2), Math.round(c.y + c.h / 2)); if (!await until('', () => app.find('Play', 'button'), 2500).catch(() => 0)) { did.push('(missed)'); aimed = ''; return } const met = (await app.text()).map(t => BIRD.exec(t ?? '')?.[0]).find(Boolean); await sleep(below(400)); await app.click('Back', 'button'); aimed = met && still ? `film ${met}` : ''; did.push(met) }, // sleep: somebody reads
  'out and in': async () => { await app.click('Back', 'button'); await app.click('Films', 'button'); aimed = '' },
}
// Two presses in a hurry may reach the server the wrong way round, on a connection each. Then the one that was pressed last counts.
const KEYS = { Name: 'SortName', 'Date added': 'DateCreated,SortName', 'Release date': 'PremiereDate,SortName', Length: 'Runtime,SortName', 'Last watched': 'DatePlayed,SortName', Random: 'Random' }
const current = () => { const [by, other] = order, down = other !== ['Date added', 'Release date', 'Last watched'].includes(by); return asked.findLast(p => { const u = new URL(p, 'http://x').searchParams; return u.get('sortBy') === KEYS[by] && (by === 'Random' || /^Desc/.test(u.get('sortOrder') ?? '') === down) }) ?? asked.at(-1) }
const bare = p => p.replace(/&limit=\d+/, ''), truth = async () => { const r = await api.get(bare(current())); return r.json.Items.map(i => plain(i.Name)) }
/// Where the piece begins in the server's list, or what is wrong with it.
const piece = (some, all) => { const at = all.indexOf(some[0]); return some.every((t, i) => all[at + i] === t) ? at : -1 }
const until_ = Date.now() + seconds * 1000; console.log(`lists: seed ${seed}`)
if (process.argv.includes('--look')) { console.log((await app.buttons()).slice(0, 30).join(' | ')); await app.click('Sort: Name', 'button'); console.log((await app.buttons()).slice(0, 20).join(' | ')); await app.click('Sort: Name', 'button'); const f = (await app.buttons()).find(b => /^Filter/.test(b)); await app.click(f, 'button'); console.log((await app.buttons()).slice(0, 20).join(' | ')); await app.click(f, 'button') }
try {
  for (; Date.now() < until_ && faults < 6; rounds++) {
    rough = true; did.push('/')
    for (let n = 1 + below(6); n > 0; n--) { const what = pick(['end', 'end', 'home', 'down', 'sort', 'filter', 'film', 'out and in']); did.push(what); await HANDS[what]().catch(async e => { if (!await app.find('Try again', 'button')) throw e }); if (below(2)) await sleep(below(500)) } // sleep: hands
    rough = false; await until('the answers', () => open === 0, 10000); await sleep(400) // sleep: what comes last is drawn
    for (let k = 0; k < 4 && await app.find('Try again', 'button'); k++) { again++; did.push('try again'); await app.click('Try again', 'button'); await sleep(700); if (aimed !== 'home') aimed = '' }
    await until('quiet', async () => { const n = asked.length; await sleep(250); return open === 0 && asked.length === n }, 10000)
    await app.check(); const all = await truth(), random = /sortBy=Random/.test(current()); if (!all.length) { if ((await shown()).length) await fault('films where there are none'); continue }
    if (random) { if (/limit=/.test(current())) await fault('random order in two parts'); await top(); await HANDS.sort(); continue }
    let some, at; const right = async () => { some = await shown(); at = some.length ? piece(some, all) : -1; return at >= 0 && (aimed !== 'end' || at + some.length === all.length) && (aimed !== 'home' || at === 0) && (!aimed.startsWith('film ') || piece(before, all) < 0 || some.includes(aimed.slice(5))) }
    await until('', right, 6000).catch(() => fault(at < 0 ? 'not a piece of the list' : `at ${at} of ${all.length}, aimed at "${aimed}"`, some.join(' ')))
    for (const way of ['end', 'home']) { await HANDS[way](); await until('', right, 6000).catch(() => fault(`${way} leads to ${at} (${some.length} shown) of ${all.length}`, some.join(' '))) }
  }
} catch (e) { await fault(e.message.split('\n')[0], (await app.text().catch(() => [])).filter(Boolean).slice(0, 14).join(' | ')) }
console.log(`lists: ${rounds} rounds, ${asked.length} lists asked for, ${asked.filter(p => /limit=/.test(p)).length} of them only the beginning, ${troubles.late} late, ${troubles[502]} refused, ${troubles.cut} cut, tried again ${again} times: ${faults ? `${faults} faults, seed ${seed}` : 'no fault'}`)
await person.leave().catch(e => { faults++; console.log(e.message.split('\n')[0]) }); door.close(); door.closeAllConnections(); await server.close(); rmSync(dir, { recursive: true, force: true }); process.exit(faults ? 1 : 0)
