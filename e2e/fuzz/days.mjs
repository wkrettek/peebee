// Random days: several users and devices do anything in any order, with stops and crashes in between.
//   e2e/run.sh days [--for SECONDS] [--seed N] [--log]
// Next to the server is a small model of what it should know. In each round one to four things are asked at the
// same moment, and now and then the server is killed while it works on them. Afterwards there has to be an order
// in which they explain every answer and all that the server knows now. What was answered has happened, also
// after a crash. What wasn't may have. Nobody ever sees, hears of or changes what is another's.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Api, MEDIA, NOWHERE, PASS, USER, finishSetup, sleep } from '../lib.mjs'
import { Server } from '../server.mjs'

const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60), loud = process.argv.includes('--log')
let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)], one = n => below(n) === 0

// ---- What there is to watch ----
const tmp = mkdtempSync(join(tmpdir(), 'peebee-days-')), LONG = 'movies/Long Drift (2010)/Long Drift (2010).mp4', SHORT = 'movies/A Green Sea (2005)/A Green Sea (2005).mp4', EPISODE = 'shows/Fin Tales (2020)/Season 01/Fin Tales S01E01.mp4'
const put = (from, to) => { mkdirSync(join(to, '..'), { recursive: true }); copyFileSync(join(MEDIA, from), to) }
const LIBRARIES = { Ones: 'movies', Twos: 'movies', Shows: 'tvshows' }
/// Things that can be taken away and put back, by name: the library, and whether it is long.
const FILMS = { 'Long A': ['Ones', true], 'Long B': ['Ones', true], 'Short A': ['Ones', false], 'Long C': ['Twos', true], 'Short B': ['Twos', false], 'S01E01': ['Shows', false], 'S01E02': ['Shows', true], 'S02E01': ['Shows', false] }
/// The names its file may have in its folder. All of them are the same film (DIFF-19, DIFF-20), and two at once are versions.
const file = (f, name) => { const [library] = FILMS[f], d = join(tmp, name ? 'here' : 'away', library); return library === 'Shows' ? join(d, 'Tales (2020)', `Season ${f.slice(1, 3)}`, `Tales ${f}${name === 'b' ? ' 720p' : ''}.mp4`) : join(d, `${f} (2001)`, `${f} (2001)${name === 'b' ? ' - 720p' : ''}.mp4`) }
const FORMS = ['a', 'b', 'ab', '']
for (const [f, [library, long]] of Object.entries(FILMS)) { for (const n of ['a', '']) put(long ? LONG : library === 'Shows' ? EPISODE : SHORT, file(f, n)) }
/// Moves files until each film has the form in `forms`. A second version is copied beside it and then named, as a careful person does.
const arrange = (was, forms) => { for (const f of Object.keys(FILMS)) if (was[f] !== forms[f]) {
  for (const n of 'ab') { if (was[f].includes(n) && !forms[f].includes(n)) rmSync(file(f, n)); else if (!was[f].includes(n) && forms[f].includes(n)) { mkdirSync(join(file(f, n), '..'), { recursive: true }); copyFileSync(file(f, ''), `${file(f, n)}.part`); renameSync(`${file(f, n)}.part`, file(f, n)) } }
} }
// One that always stays, because a folder that is empty counts as a drive that isn't there (LIB-9).
for (const l of ['Ones', 'Twos']) put(SHORT, join(tmp, 'here', l, `Stays ${l} (2001)`, `Stays ${l} (2001).mp4`))
put(EPISODE, join(tmp, 'here', 'Shows', 'Stays (2002)', 'Season 01', 'Stays S01E01.mp4'))
const STAYS = { 'Stays Ones': 'Ones', 'Stays Twos': 'Twos', 'Stays S01E01': 'Shows', Stays: 'Shows' }

// ---- The model ----
// `users`: by handle, {name, pw, prefs, shown}. `sessions`: by handle, {user, device}. `watches`: `user/film`.
// `soft` holds the resume points since the last one that has to be on the disk, and `maybe` those that a crash may
// have gone back to while nobody could see it.
const fresh = () => ({ users: { root: { name: USER, pw: PASS, prefs: '', shown: '' } }, sessions: { root: { user: 'root', device: 'root' } }, watches: {}, libraries: {}, forms: Object.fromEntries(Object.keys(FILMS).map(f => [f, 'a'])), listed: [], pictures: {}, chosen: {} })
const NONE = { played: false, position: 0, plays: 0, favourite: false }
const listing = w => { w.listed = Object.keys(FILMS).filter(f => w.libraries[FILMS[f][0]] !== undefined && w.forms[f]) }
const parts = (w, item) => item === 'Tales' ? w.listed.filter(f => FILMS[f][0] === 'Shows') : w.listed.includes(item) ? [item] : []
const drop = (w, test) => { for (const [h, s] of Object.entries(w.sessions)) if (test(s, h)) delete w.sessions[h] }
let ticks = {}
const COLOURS = ['red', 'green', 'blue'], PICTURES = Object.fromEntries(COLOURS.map(c => { const p = join(tmp, `${c}.png`); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `color=${c}:size=20x30`, '-frames:v', '1', p]); return [c, readFileSync(p)] }))
/// Does `op` to the model, and says what the server should answer.
function step(w, op) {
  const named = n => Object.keys(w.users).find(u => w.users[u].name.toLowerCase() === n.toLowerCase())
  if (op.kind === 'sign in') {
    const user = named(op.name); if (!user || w.users[user].pw !== op.pw) return 401
    drop(w, s => s.user === user && s.device === op.device); w.sessions[op.id] = { user, device: op.device }; return 200
  }
  const me = w.sessions[op.by]?.user; if (!me) return 401
  const root = me === 'root', key = `${op.about ?? me}/${op.item}`
  const save = (k, v) => { w.watches[k] = v }
  switch (op.kind) {
    case 'sign out': delete w.sessions[op.by]; return 204
    case 'add user': if (!root) return 403; if (named(op.name)) return 400; w.users[op.id] = { name: op.name, pw: op.pw, prefs: '', shown: '' }; return 200
    case 'delete user':
      if (!root) return 403; if (!w.users[op.whom]) return 404; if (op.whom === 'root') return 400
      delete w.users[op.whom]; drop(w, s => s.user === op.whom); for (const kept of [w.watches, w.chosen]) for (const k of Object.keys(kept)) if (k.startsWith(`${op.whom}/`)) delete kept[k]
      return 204
    case 'password':
      if (op.whom !== me && !root) return 403; if (!w.users[op.whom]) return 404
      if (op.whom === me && w.users[me].pw !== op.old) return 403
      w.users[op.whom].pw = op.pw; drop(w, (s, h) => s.user === op.whom && !(op.whom === me && h === op.by)); return 204
    case 'settings': w.users[me].prefs = op.value; return 204
    case 'display': w.users[me].shown = op.value; return 204
    case 'files': w.forms = op.forms; listing(w); return 204
    case 'add library': if (!root) return 403; if (w.libraries[op.name] !== undefined) return 400; w.libraries = { ...w.libraries, [op.name]: op.live }; listing(w); return 204
    case 'remove library': if (!root) return 403; if (w.libraries[op.name] === undefined) return 404; w.libraries = { ...w.libraries }; delete w.libraries[op.name]; listing(w); return 204
    // An uploaded picture comes first. Deleting it brings back the film's own, and deleting that hides it.
    case 'picture': if (!root) return 403; if (!w.listed.includes(op.item)) return 404; w.pictures[op.item] = op.colour; return 204
    case 'no picture': if (!root) return 403; if (!w.listed.includes(op.item)) return 404; w.pictures[op.item] = COLOURS.includes(w.pictures[op.item]) ? 'own' : 'none'; return 204
    case 'favourite': case 'mark': {
      if (op.about && op.about !== me) return 403
      const all = parts(w, op.item); if (!all.length) return 404
      if (op.kind === 'favourite') save(key, { ...NONE, ...w.watches[key], favourite: op.on, soft: undefined })
      else for (const f of all) { const k = `${me}/${f}`, old = { ...NONE, ...w.watches[k] }; save(k, { played: op.on, position: 0, plays: op.on ? Math.max(old.plays, 1) : 0, favourite: old.favourite }) }
      return 200
    }
    case 'play': case 'progress': case 'stop': {
      if (!w.listed.includes(op.item)) return 204
      // A film with versions starts with the one that was played last.
      if (op.kind === 'progress' && w.forms[op.item] === 'ab') w.chosen[key] = !!op.second
      const old = { ...NONE, ...w.watches[key] }, length = ticks[op.item], now = { ...old, soft: undefined }
      if (op.kind === 'play') now.plays++
      else {
        const at = op.at ?? (op.kind === 'stop' ? length : null); if (at === null) return 204
        if (at > length - Math.trunc(length / 10)) { now.played = true; now.position = 0 } else now.position = length < 3e9 || at < Math.trunc(length / 20) ? 0 : at
        delete now.maybe
      }
      // While something plays, its position is only written now and then.
      if (op.kind === 'progress' && now.played === old.played) now.soft = [...(old.soft ?? []), ...[old.position, ...(old.maybe ?? [])].map(position => ({ position, until: Date.now() }))]
      save(key, now); return 204
    }
  }
  throw Error(op.kind)
}

// ---- The server ----
const server = await Server.fresh(), die = async () => { server.proc.kill('SIGKILL'); await server.exited; await server.start() }
// Setting up is interrupted too. Whoever was told that the server is theirs still has it afterwards, and nobody else.
{
  const nobody = new Api(server.url, 'setup'), tries = [USER, 'other'].map(Name => nobody.post('/Startup/User', { Name, Password: PASS }).then(r => [Name, r.status], () => [Name, null]))
  if (one(2)) await Promise.race(tries); else await sleep(below(400))
  await die(); const won = (await Promise.all(tries)).filter(t => t[1] === 204).map(t => t[0]), name = (await nobody.get('/Startup/User')).json.Name
  if (won.length > 1 || won.length && name !== won[0]) { console.log(`FOUND in setup, with seed ${seed}: ${won} was told yes, and the first user is "${name}"`); await server.close(); process.exit(1) }
  if (name !== USER) { await server.close(); Object.assign(server, await Server.fresh()); await new Api(server.url, 'setup').post('/Startup/User', { Name: USER, Password: PASS }) }
  {
    const first = new Api(server.url, 'setup')
    const done = first.post('/Startup/Complete').then(r => r.status, () => null); await (one(2) ? done : sleep(below(5))); await die()
    if ((await done) === 204 && (await first.get('/Startup/User')).status !== 401) { console.log(`FOUND in setup, with seed ${seed}: it was finished, and is open again`); await server.close(); process.exit(1) }
    if ((await first.get('/Startup/User')).status === 200) await first.post('/Startup/Complete')
  }
}
const root = await new Api(server.url).as('root'), people = { root: root.userId }, tokens = { root }, items = {}, others = {}, sockets = new Map()
const log = [], say = line => { log.push(line); if (log.length > 60) log.shift(); if (loud) console.log(line) }
const list = async api => (await api.items('recursive=true&includeItemTypes=Movie,Episode,Series&fields=Path,MediaSources')).Items
const called = i => i.Type === 'Series' ? basename(i.Path).replace(/ \(.*/, '') : basename(i.Path).replace(/^Tales /, '').replace(/( \(\d+\))?( - 720p| 720p)?\.mp4$/, '')

const LANGUAGES = ['eng', 'ger', 'jpn']
const send = async op => {
  const api = op.by ? tokens[op.by] ?? root : new Api(server.url, op.device), id = items[op.item] ?? NOWHERE, u = op.about ? people[op.about] ?? NOWHERE : api.userId
  // Each address has its own count of wrong passwords, and this isn't about those.
  const headers = { 'X-Forwarded-For': `10.${below(250)}.${below(250)}.${below(250)}` }
  switch (op.kind) {
    case 'sign in': { const r = await api.post('/Users/AuthenticateByName', { Username: op.name, Pw: op.pw }, { headers }); if (r.status === 200) tokens[op.id] = new Api(server.url, op.device, r.json.AccessToken, r.json.User.Id); return r }
    case 'sign out': return api.post('/Sessions/Logout')
    case 'add user': { const r = await api.post('/Users/New', { Name: op.name, Password: op.pw }); if (r.status === 200) people[op.id] = r.json.Id; return r }
    case 'delete user': return api.del(`/Users/${people[op.whom] ?? NOWHERE}`)
    case 'password': return api.post(`/Users/Password?userId=${people[op.whom] ?? NOWHERE}`, { CurrentPw: op.old, NewPw: op.pw })
    case 'settings': return api.post('/Users/Configuration', { SubtitleLanguagePreference: op.value, HidePlayedInLatest: true })
    case 'display': return api.post('/DisplayPreferences/usersettings?client=days', { CustomPrefs: { a: op.value } })
    // A folder that is watched needs no scan.
    case 'files': arrange(op.was, op.forms); return op.quiet ? { status: 204 } : api.post('/Library/Refresh')
    case 'picture': return api.call('POST', `/Items/${id}/Images/Primary`, PICTURES[op.colour].toString('base64'), { raw: true, headers: { 'Content-Type': 'image/png' } })
    case 'no picture': return api.del(`/Items/${id}/Images/Primary`)
    case 'add library': return api.post(`/Library/VirtualFolders?name=${op.name}&collectionType=${LIBRARIES[op.name]}&refreshLibrary=true&paths=${encodeURIComponent(join(tmp, 'here', op.name))}`, { LibraryOptions: { EnableRealtimeMonitor: op.live, TypeOptions: ['Movie', 'Episode'].map(Type => ({ Type, MetadataFetchers: [], ImageFetchers: [] })) } })
    case 'remove library': return api.del(`/Library/VirtualFolders?name=${op.name}`)
    case 'favourite': return api.call(op.on ? 'POST' : 'DELETE', `/UserFavoriteItems/${id}?userId=${u}`)
    case 'mark': return api.call(op.on ? 'POST' : 'DELETE', `/UserPlayedItems/${id}?userId=${u}`)
    default: return api.post(`/Sessions/Playing${{ play: '', progress: '/Progress', stop: '/Stopped' }[op.kind]}`, { ItemId: id, MediaSourceId: op.second ? others[op.item] : id, ...(op.at === null ? {} : { PositionTicks: op.at }), PlaySessionId: 'days' })
  }
}

/// Every list has to agree with what the items say of themselves.
async function agree(api, user, mine, seen) {
  const u = `userId=${api.userId}`, all = Object.keys(mine), films = all.filter(f => f !== 'Tales'), stays = Object.keys(STAYS)
  const ask = async path => { const r = await api.get(path); if (r.status !== 200) throw Error(`${path}: ${r.status}`); return r.json.Items.map(called) }
  const same = (what, a, b, order) => { const [x, y] = [a, b].map(l => JSON.stringify(order ? l : l.filter(n => !stays.includes(n)).sort())); if (x !== y) seen.odd.push(`${what} for ${user.Name}: ${x}, not ${y}`) }
  same('continue watching', await ask(`/UserItems/Resume?${u}&fields=Path`), films.filter(f => mine[f].PlaybackPositionTicks > 0).sort((a, b) => mine[a].LastPlayedDate < mine[b].LastPlayedDate ? 1 : -1), true)
  const kinds = 'recursive=true&includeItemTypes=Movie,Episode&fields=Path', filters = { IsFavorite: d => d.IsFavorite, IsPlayed: d => d.Played, IsUnplayed: d => !d.Played, IsResumable: d => d.PlaybackPositionTicks > 0 }
  const f = Object.keys(filters)[rounds % 4]; same(f, await ask(`/Items?${u}&${kinds}&filters=${f}`), films.filter(n => filters[f](mine[n])))
  // The episode after the last one watched, or one that was begun in a show of which none is watched.
  const episodes = films.filter(n => /^S\d/.test(n)).sort(), last = episodes.findLastIndex(e => mine[e].Played), next = last < 0 ? episodes.find(e => mine[e].PlaybackPositionTicks > 0 || mine[e].LastPlayedDate) : episodes[last + 1]
  same('next up', await ask(`/Shows/NextUp?${u}&fields=Path`), next ? [next] : [], true)
}

/// All that the server says it knows.
async function look() {
  const good = async (r, what) => { if ((await r).status !== 200) throw Error(`${what}: ${(await r).status}`); return (await r).json }
  const users = await good(root.get('/Users'), 'listing users'), seen = { sessions: {}, users: {}, watches: {}, listed: {}, pictures: {}, odd: [] }
  if ((await root.get('/Startup/User')).status !== 401) seen.odd.push('setup is open again')
  seen.libraries = (await good(root.get('/Library/VirtualFolders'), 'listing libraries')).map(l => l.Name).sort()
  for (const u of users) seen.users[u.Name] = { id: u.Id, admin: u.Policy.IsAdministrator, prefs: u.Configuration.SubtitleLanguagePreference }
  await Promise.all(Object.entries(tokens).map(async ([h, api]) => {
    const r = await api.get('/Users/Me'); if (r.status !== 200) { seen.sessions[h] = r.status; return }
    seen.sessions[h] = r.json.Id; if (seen.watches[r.json.Id]) return
    const mine = seen.watches[r.json.Id] = {}; seen.listed[r.json.Id] = []
    for (const i of await list(api)) { const n = called(i); if (n !== 'Tales') seen.listed[r.json.Id].push(n); if (STAYS[n]) continue; if (items[n] && items[n] !== i.Id) seen.odd.push(`${n} has another ID now`); items[n] = i.Id; if (i.RunTimeTicks) ticks[n] = i.RunTimeTicks; mine[n] = { ...i.UserData, first: i.MediaSources?.[0].Path, versions: i.MediaSources?.length }; for (const m of i.MediaSources ?? []) if (m.Id !== i.Id) others[n] = m.Id }
    await agree(api, r.json, mine, seen)
    const shown = (await good(api.get('/DisplayPreferences/usersettings?client=days'), 'display settings')).CustomPrefs.a ?? ''; seen.users[r.json.Name].shown = shown
  }))
  await Promise.all(Object.keys(FILMS).filter(f => items[f]).map(async f => { const r = await fetch(`${server.url}/Items/${items[f]}/Images/Primary`), b = Buffer.from(await r.arrayBuffer()); seen.pictures[f] = r.status === 200 ? COLOURS.find(c => PICTURES[c].equals(b)) ?? 'another' : r.status }))
  return seen
}

/// Opens the live connection of a sign-in, if it has none, and keeps what it hears.
async function listen(h) {
  if (sockets.has(h) || !tokens[h]) return
  const s = new WebSocket(`${server.url.replace('http', 'ws')}/socket?ApiKey=${tokens[h].token}&deviceId=${tokens[h].device}`); s.heard = []; sockets.set(h, s)
  s.onmessage = m => s.heard.push(JSON.parse(m.data)); s.onclose = () => { s.closed = true }; await new Promise(done => { s.onopen = done; s.onerror = done })
}
/// What is wrong with what the live connections heard while `ops` were done, with a model from before and one from after.
async function hearing(before, after, ops, answers) {
  const bad = []
  for (const [h, s] of sockets) {
    const mine = tokens[h]?.userId ?? s.user; s.user = mine
    if (!after.sessions[h]) { for (let i = 0; i < 100 && !s.closed; i++) await sleep(20); if (!s.closed) bad.push(`the live connection of ${h} outlives its sign-in`); sockets.delete(h); s.close(); continue }
    if (s.closed) { bad.push(`the live connection of ${h} closed by itself`); sockets.delete(h); continue }
    for (const o of ops) if (['favourite', 'mark'].includes(o.kind) && answers.get(o) === 200 && before.sessions[o.by]?.user === after.sessions[h].user) {
      const told = () => s.heard.some(m => m.MessageType === 'UserDataChanged' && m.Data.UserDataList.some(d => d.ItemId === items[o.item])); for (let i = 0; i < 100 && !told(); i++) await sleep(20)
      if (!told()) bad.push(`${h} didn't hear of ${JSON.stringify(o)}`)
    }
    for (const m of s.heard) if (m.MessageType === 'UserDataChanged' && m.Data.UserId !== mine) bad.push(`${h} heard what is another's: ${JSON.stringify(m.Data)}`)
    s.heard = []
  }
  return bad
}

/// Where the resume point may be. The server saves it after 30 s at the latest.
const possible = (m, crashed) => [m.position, ...(m.maybe ?? []), ...(crashed ? (m.soft ?? []).filter(o => crashed - o.until < 40000).map(o => o.position) : [])]
/// What differs between a model and what was seen.
function wrong(w, seen, crashed) {
  const bad = [...seen.odd], same = (what, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) bad.push(`${what}: ${JSON.stringify(a)}, not ${JSON.stringify(b)}`) }
  same('users', Object.keys(seen.users).sort(), Object.values(w.users).map(u => u.name).sort())
  same('libraries', seen.libraries, Object.keys(w.libraries).sort())
  for (const [f, p] of Object.entries(seen.pictures)) { const m = w.pictures[f]; same(`the picture of ${f}`, p, w.listed.includes(f) && COLOURS.includes(m) ? m : 404) }
  for (const [h, u] of Object.entries(w.users)) {
    const s = seen.users[u.name]; if (!s) continue
    if (people[h] && people[h] !== s.id) bad.push(`${u.name} is another user now`)
    same(`${u.name} is an administrator`, s.admin, h === 'root'); same(`${u.name}'s settings`, s.prefs || '', u.prefs); if (s.shown !== undefined) same(`${u.name}'s display settings`, s.shown, u.shown)
    const mine = seen.watches[s.id]; if (!mine) continue
    same(`what ${u.name} is shown`, seen.listed[s.id].sort(), [...w.listed, ...Object.keys(STAYS).filter(n => w.libraries[STAYS[n]] !== undefined)].sort())
    for (const f of w.listed) {
      const d = mine[f], m = { ...NONE, ...w.watches[`${h}/${f}`] }; if (!d) continue
      const positions = possible(m, crashed)
      same(`${f} for ${u.name}`, [d.Played, d.PlayCount, d.IsFavorite], [m.played, m.plays, m.favourite])
      const [first, second] = FILMS[f][0] === 'Shows' ? 'ba' : 'ab', starts = w.forms[f] === 'ab' ? w.chosen[`${h}/${f}`] ? second : first : w.forms[f]; same(`the version of ${f} for ${u.name}`, [d.first, d.versions], [file(f, starts), w.forms[f].length])
      if (!positions.includes(d.PlaybackPositionTicks)) bad.push(`${f} for ${u.name}: at ${d.PlaybackPositionTicks}, not ${positions}`)
    }
    const all = parts(w, 'Tales'), left = all.filter(f => !w.watches[`${h}/${f}`]?.played).length
    if (all.length && mine.Tales) same(`Tales for ${u.name}`, [mine.Tales.Played, mine.Tales.UnplayedItemCount, mine.Tales.IsFavorite], [left === 0, left, w.watches[`${h}/Tales`]?.favourite ?? false])
  }
  for (const h of Object.keys(tokens)) { const s = w.sessions[h], id = s && (people[s.user] ?? seen.users[w.users[s.user].name]?.id); same(`sign-in ${h}`, seen.sessions[h], s ? id : 401) }
  return bad
}
/// Every order of `ops`, without any of those in `perhaps`.
function* orders(ops, perhaps) {
  yield* (function* go(done, rest) {
    if (rest.every(o => perhaps.has(o))) yield done
    for (const o of rest) yield* go([...done, o], rest.filter(r => r !== o))
  })([], ops)
}

// ---- The days ----
let worlds = [fresh()], count = 0, rounds = 0, crashes = 0, stops = 0, failed = null
const NAMES = ['Ann', 'bob', 'Çelik', 'dora x'], WORDS = ['alpha', 'beta', 'gamma']
const ACTIONS = { 'sign in': 5, 'sign out': 2, 'add user': 2, 'delete user': 1, password: 2, settings: 2, display: 2, files: 3, picture: 2, 'no picture': 1, 'add library': 3, 'remove library': 1, favourite: 5, mark: 6, play: 4, progress: 10, stop: 5 }
const HAT = Object.entries(ACTIONS).flatMap(([k, n]) => Array(n).fill(k))
/// Something to do, that makes sense or nearly.
function invent(w, busy) {
  const id = `${++count}`, missing = Object.keys(LIBRARIES).find(l => w.libraries[l] === undefined), kind = rounds <= 3 ? 'add library' : pick(HAT), op = { id, kind }
  const users = Object.keys(w.users), handles = Object.keys(w.sessions).filter(h => tokens[h]), any = Object.keys(tokens)
  const from = users.length ? pick(users) : 'root'
  op.by = one(15) ? pick(any) : pick(handles)
  const admin = () => { op.by = one(8) ? op.by : 'root' }, item = () => { const all = [...Object.keys(FILMS), 'Tales'].filter(f => !busy.has(FILMS[f]?.[0] ?? 'Shows')); if (!all.length) return false; op.item = pick(all); return true }
  switch (kind) {
    case 'sign in': delete op.by; op.name = one(10) ? pick(NAMES) : w.users[from].name; if (one(4)) op.name = op.name.toUpperCase(); op.pw = one(8) ? 'wrong' : w.users[from].pw; op.device = pick(['tv', 'phone']); break
    case 'sign out': if (op.by === 'root') return null; break
    case 'add user': admin(); op.name = pick(NAMES); op.pw = pick(WORDS); break
    case 'delete user': admin(); op.whom = one(10) ? 'root' : from; break
    // Only root's own device changes root's password, so that it stays signed in.
    case 'password': op.whom = one(3) ? from : w.sessions[op.by]?.user ?? from; if (op.whom === 'root') op.by = one(4) ? op.by : 'root'; if (w.sessions[op.by]?.user === 'root' && op.whom === 'root') op.by = 'root'
      op.old = one(8) ? 'wrong' : w.users[op.whom]?.pw; op.pw = pick(WORDS); break
    case 'settings': op.value = pick(LANGUAGES); break
    case 'display': op.value = pick(WORDS); break
    case 'files': case 'add library': case 'remove library': {
      if (busy.size) return null; admin()
      if (kind === 'files') {
        // Watched folders are told by the system, and the others need a scan.
        op.was = w.forms; op.forms = { ...w.forms }; op.by = 'root'; op.quiet = !one(3)
        for (const f of Object.keys(FILMS)) if (one(5) && !(op.quiet && w.libraries[FILMS[f][0]] === false)) { op.forms[f] = pick(FORMS); if (op.forms[f] !== op.was[f]) busy.add(FILMS[f][0]) }
        if (!busy.size) return null
      } else { op.name = kind === 'add library' && missing && !one(8) ? missing : pick(Object.keys(LIBRARIES)); if (kind === 'add library') op.live = !one(3); if (rounds <= 3) op.by = 'root'; busy.add(op.name) }
      break
    }
    case 'picture': case 'no picture': admin(); if (!item() || op.item === 'Tales') return null; op.colour = kind === 'picture' ? pick(COLOURS) : undefined; break
    default:
      if (!item()) return null
      if (kind === 'favourite' || kind === 'mark') { op.on = !one(3); if (one(12)) op.about = from } else { if (op.item === 'Tales') return null; const long = ticks[op.item] ?? 4e9; op.at = one(10) ? null : below(20) * Math.trunc(long / 19); if (kind === 'progress' && w.forms[op.item] === 'ab' && others[op.item]) op.second = one(2) }
  }
  return op
}

const end = Date.now() + seconds * 1000
console.log(`Random days for ${seconds} s. Seed ${seed}.`)
try {
  while (Date.now() < end && !failed) {
    rounds++
    const w = worlds[0], busy = new Set(), ops = [], many = rounds <= 3 ? 1 : 1 + below(4)
    while (ops.length < many) { const op = invent(w, busy); if (op) { if ([...busy].includes(FILMS[op.item]?.[0] ?? (op.item ? 'Shows' : ''))) continue; ops.push(op) } }
    // What touches a library that is changing waits for another round.
    for (let i = ops.length - 1; i >= 0; i--) if (ops[i].item && busy.has(FILMS[ops[i].item]?.[0] ?? 'Shows')) ops.splice(i, 1)
    const crash = one(6), slow = ops.some(o => /sign in|add user|password/.test(o.kind)), after = below(slow ? 700 : busy.size ? 60 : 8)
    const answers = new Map(), asked = ops.map(async o => { try { answers.set(o, (await send(o)).status) } catch (e) { answers.set(o, null) } })
    // The worst moment is right after an answer.
    if (crash) { await (one(2) ? sleep(after) : Promise.race(asked)); server.proc.kill('SIGKILL'); await server.exited; crashes++ }
    await Promise.all(asked)
    for (const o of ops) say(`${rounds}${crash ? '!' : ' '} ${JSON.stringify({ ...o, was: undefined })} -> ${answers.get(o)}`)
    if (!crash && ops.some(o => answers.get(o) === null)) { failed = [`no answer\n${server.log}`]; break }
    if (ops.some(o => answers.get(o) >= 500)) { failed = [`an error of its own\n${server.log}`]; break }
    const when = Date.now(), stopped = !crash && one(25)
    if (crash) await server.start(); else if (stopped) { stops++; say(`${rounds}  stop and start`); await server.restart() }
    // Asked to wait, so nothing happened.
    const real = ops.filter(o => answers.get(o) !== 429), perhaps = new Set(real.filter(o => answers.get(o) === null)), out = new Map()
    for (const old of worlds) for (const order of orders(real, perhaps)) {
      const now = structuredClone(old); if (order.every(o => { const a = step(now, o); return perhaps.has(o) || a === answers.get(o) })) {
        // The files have moved, whether or not the server was still told.
        for (const o of ops) if (o.kind === 'files') { now.forms = o.forms; listing(now) }
        out.set(JSON.stringify(now, (k, v) => k === 'until' ? 0 : v), now)
      }
    }
    if (!out.size) { failed = ['no order of these gives those answers']; break }
    // A scan goes on after it is answered, and one starts by itself after a crash.
    let best, seen; const patient = Date.now() + (busy.size || crash ? 20000 : 0)
    for (;;) {
      seen = await look(); const tried = [...out.values()].map(o => [o, wrong(o, seen, crash && when)]).sort((a, b) => a[1].length - b[1].length); best = tried.filter(t => !t[1].length).map(t => t[0])
      if (best.length || Date.now() > patient) { if (!best.length) failed = tried[0][1]; break }
      await sleep(20)
    }
    if (failed) break
    // A stop ends every live connection, and that is as it should be.
    if (crash || stopped) sockets.clear(); else { const bad = await hearing(w, best[0], ops, answers); if (bad.length) { failed = bad; break } }
    if (one(3)) await listen(pick(Object.keys(best[0].sessions)))
    for (const b of best) {
      // After a crash, what is there is what was saved.
      for (const [k, v] of Object.entries(b.watches)) {
        const [h, f] = k.split('/'), d = b.listed.includes(f) && seen.watches[seen.users[b.users[h]?.name]?.id]?.[f]
        if (d && (crash || v.maybe)) { v.position = d.PlaybackPositionTicks; delete v.maybe } else if (crash && v.soft) v.maybe = [...new Set(possible(v, when))]
        if (crash) delete v.soft; else if (v.soft) v.soft = v.soft.filter(o => Date.now() - o.until < 40000)
      }
      for (const [h, u] of Object.entries(b.users)) people[h] ??= seen.users[u.name].id
    }
    worlds = best.slice(0, 50)
    // Old sign-ins are asked about for a while, and then forgotten.
    for (const h of Object.keys(tokens)) if (h !== 'root' && +h < count - 60 && !worlds.some(o => o.sessions[h])) delete tokens[h]
  }
} catch (e) { failed = [`${e.stack}\n${server.log}`] }
if (failed) console.log(`\nFOUND in round ${rounds}, with seed ${seed}:\n  ${failed.join('\n  ')}\n\nWhat happened before, "!" with a crash:\n  ${log.slice(-25).join('\n  ')}\n\nThe model was at ${worlds.length > 1 ? `one of ${worlds.length}, such as ` : ''}${JSON.stringify(worlds[0])}`)
else console.log(`${rounds} rounds with ${count} things done, ${crashes} crashes and ${stops} stops: nothing was lost or mixed up.`)
await server.close(); rmSync(tmp, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
