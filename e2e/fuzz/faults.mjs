// Lets the disk under the server fail while people use it, and checks that nothing is lost and all of it recovers.
//   e2e/run.sh faults [--for SECONDS] [--seed N] [--verbose]
// In each round several users change things, and films come and go, while the disk is full, broken, read-only or out of file handles. Then it
// works again. After a request that was answered with success, the change is there, now and after a restart. After one
// that failed, it may be there or not, but a restart changes nothing. The server never stops by itself.
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Api, MEDIA, PASS, addLibrary, finishSetup, scan, sleep } from '../lib.mjs'
import { Server } from '../server.mjs'
import { FAULTS, failingDisk } from './disk.mjs'

const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60), verbose = process.argv.includes('--verbose')
let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)]

const set = failingDisk(), dir = mkdtempSync(join(tmpdir(), 'faults-')), films = join(dir, 'films')
cpSync(join(MEDIA, 'movies'), films, { recursive: true })
const server = await Server.fresh(); await finishSetup(server.url); const admin = await new Api(server.url).as('faults')
for (const [name, kind, path] of [['Films', 'movies', films], ['Shows', 'tvshows', `${MEDIA}/shows`]]) await addLibrary(admin, name, kind, path, name === 'Films')
await scan(admin, 'the first scan', async () => { const l = (await admin.items('recursive=true&includeItemTypes=Movie,Episode')).Items; return l.length === 8 && l.every(i => i.RunTimeTicks > 0) })
const items = (await admin.items('recursive=true&includeItemTypes=Movie,Episode')).Items.map(i => ({ id: i.Id, ticks: i.RunTimeTicks }))

let log = [], finds = 0, rounds = 0, steps = 0, refused = 0, made = 0, slowest = 0, late = 0
const find = text => { finds++; process.exitCode = 1; console.log(`\nRound ${rounds}: ${text}\n${log.map(l => `   ${l}`).join('\n')}\n   The server said: ${server.log.trim().split('\n').slice(-6).join('\n      ')}`) }
/// What is known: a value that was answered with success, or several that may be there after a failure.
const know = new Map(); const sure = (k, v) => know.set(k, [v]), unsure = (k, v) => know.set(k, [...(know.get(k) ?? [undefined]), v])
const people = [{ name: 'fin', pass: [PASS], api: admin, owner: true }]
const put = (r, k, v) => { if (r.status < 300) sure(k, v); else unsure(k, v) }
/// Films that come and go. Nobody watches them, because their places change.
const coming = () => readdirSync(films).filter(n => n.startsWith('New ')).sort(), clip = join(MEDIA, 'movies/Red Tide (2019)/Red Tide (2019).mp4'), done = text => [{ status: 200 }, text]
/// Playlists and collections by their IDs, with what is in them. Of one that was changed while it failed nothing is known until it is read.
const lists = new Map(), entries = async (p, id) => (await p.api.get(`/Playlists/${id}/Items?userId=${p.api.userId}`)).json?.Items, mine = p => [...lists].filter(([, l]) => l.owner === p && l.kind === 'list')
const relist = (r, id, now) => { const l = lists.get(id); if (r.status < 300) sure(`${l.owner.name} list ${id}`, now.join()); else unsure(`${l.owner.name} list ${id}`, now.join()) }
// A plugin with one setting. Its files are written beside the database.
const plug = join(server.dir, 'plugins/note'); mkdirSync(plug, { recursive: true }); writeFileSync(join(plug, 'plugin.toml'), 'name = "Note"\nversion = "1"\napi = 1\nwants = ["user.added"]\n[setting.v]\ndefault = ""\n'); writeFileSync(join(plug, 'main.lua'), 'function on.user_added(e) log(settings.v) end')
const note = (await admin.get('/Plugins')).json.find(p => p.Name === 'Note').Id
const STEPS = {
  'list made': async p => { const ids = items.filter(() => below(3) === 0).map(i => i.id), r = await p.api.post('/Playlists', { Name: `L${made++}`, Ids: ids, UserId: p.api.userId }); if (r.status < 300) { lists.set(r.json.Id, { owner: p, kind: 'list' }); relist(r, r.json.Id, ids) } return [r, `${r.json?.Id?.slice(0, 6)} ${ids.length}`] },
  'list more': async p => { const [id] = pick(mine(p)) ?? []; if (!id) return; const was = (await entries(p, id))?.map(i => i.Id), i = pick(items); if (!was) return; const r = await p.api.post(`/Playlists/${id}/Items?ids=${i.id}&userId=${p.api.userId}`); relist(r, id, [...was, i.id]); return [r, `${id.slice(0, 6)} ${i.id.slice(0, 6)}`] },
  'list less': async p => { const [id] = pick(mine(p)) ?? []; if (!id) return; const was = await entries(p, id); if (!was?.length) return; const out = pick(was), r = await p.api.del(`/Playlists/${id}/Items?entryIds=${out.PlaylistItemId}`); relist(r, id, was.filter(i => i.PlaylistItemId !== out.PlaylistItemId).map(i => i.Id)); return [r, `${id.slice(0, 6)} ${out.Id.slice(0, 6)}`] },
  'list goes': async p => { const [id] = pick(mine(p)) ?? []; if (!id) return; const r = await p.api.del(`/Items/${id}`), k = `${p.name} list ${id}`; if (r.status < 300) sure(k, 'gone'); else unsure(k, 'gone'); return [r, id.slice(0, 6)] },
  describe: async () => { const i = pick(items), v = `about ${made++}`, r = await admin.post(`/Items/${i.id}`, { ...await admin.item(i.id), Overview: v }); put(r, `about ${i.id}`, v); return [r, `${i.id.slice(0, 6)} ${v}`] },
  plugin: async () => { const v = `v${made++}`, r = await admin.post(`/Plugins/${note}/Configuration`, { v }); put(r, 'plugin v', v); return [r, v] },
  'plugin on': async () => { const on = below(2) === 1, r = await admin.post(`/Plugins/${note}/1/${on ? 'Enable' : 'Disable'}`); put(r, 'plugin on', on ? 'Active' : 'Disabled'); return [r, `${on}`] },
  // Long enough for a scan to run into what fails.
  wait: async () => { await sleep(1500); return done('') },
  'film comes': async () => { const n = `New ${made++} (2001)`; mkdirSync(join(films, n)); copyFileSync(clip, join(films, n, `${n}.mp4`)); return done(n) },
  'film goes': async () => { const n = pick(coming()); if (!n) return; rmSync(join(films, n), { recursive: true }); return done(n) },
  'film moves': async () => { const n = pick(coming()); if (!n) return; const to = `New ${made++} (2002)`; renameSync(join(films, n), join(films, to)); return done(`${n} -> ${to}`) },
  watched: async p => { const i = pick(items), on = below(2) === 1, r = await p.api.watched(i.id, on); put(r, `${p.name} watched ${i.id}`, on); know.delete(`${p.name} place ${i.id}`); return [r, `${i.id.slice(0, 6)} ${on}`] },
  favourite: async p => { const i = pick(items), on = below(2) === 1, r = await p.api.favourite(i.id, on); put(r, `${p.name} favourite ${i.id}`, on); return [r, `${i.id.slice(0, 6)} ${on}`] },
  place: async p => { const i = pick(items.filter(i => i.ticks > 3e9)) ?? items[0], at = Math.round(i.ticks * (0.1 + 0.7 * next())), kind = pick(['/Progress', '/Stopped']); const r = await p.api.report(kind, i.id, at / 1e7); if (i.ticks > 3e9) put(r, `${p.name} place ${i.id}`, at); return [r, `${kind} ${i.id.slice(0, 6)} ${at}`] },
  settings: async p => { const v = pick(['eng', 'ger', 'dan', 'fre']), r = await p.api.post('/Users/Configuration?userId=' + p.api.userId, { AudioLanguagePreference: v, PlayDefaultAudioTrack: true, SubtitleMode: 'Default', RememberAudioSelections: true, RememberSubtitleSelections: true }); put(r, `${p.name} language`, v); return [r, v] },
  app: async p => { const v = `${below(1e6)}`, r = await p.api.post(`/DisplayPreferences/usersettings?userId=${p.api.userId}&client=f`, { Id: 'usersettings', Client: 'f', CustomPrefs: { v } }); put(r, `${p.name} app`, v); return [r, v] },
  person: async () => { const name = `p${made++}`, pass = `pw-${name}-0`, r = await admin.post('/Users/New', { Name: name, Password: pass }); put(r, `user ${name}`, true); if (r.status < 300) people.push({ name, id: r.json.Id, pass: [pass] }); return [r, name] },
  password: async () => { const p = pick(people.filter(p => !p.owner && p.id)); if (!p) return; const pass = `pw-${made++}`, r = await admin.post(`/Users/Password?userId=${p.id}`, { NewPw: pass }); p.pass = r.status < 300 ? [pass] : [...p.pass, pass]; if (r.status < 300) p.api = undefined; return [r, `${p.name} ${pass}`] },
  'sign in': async () => { const p = pick(people.filter(p => !p.owner)); if (!p) return; const pass = p.pass.at(-1), r = await new Api(server.url, `d-${p.name}`).signIn(p.name, pass); if (r.status === 200) { p.api = new Api(server.url, `d-${p.name}`, r.json.AccessToken, r.json.User.Id); p.pass = [pass] } else if (r.status === 401 && p.pass.length === 1) find(`${p.name} can't sign in with the right password`); return [r, `${p.name} ${pass}`] },
  'sign out': async () => { const p = pick(people.filter(p => !p.owner && p.api)); if (!p) return; const old = p.api, r = await old.post('/Sessions/Logout'); if (r.status < 300) { sure(`token ${old.token}`, false); p.api = undefined } else p.api = undefined; return [r, p.name] },
  remove: async () => { const p = pick(people.filter(p => !p.owner && p.id)); if (!p || people.length < 4) return; const r = await admin.del(`/Users/${p.id}`); put(r, `user ${p.name}`, false); if (r.status < 300) { people.splice(people.indexOf(p), 1); for (const k of [...know.keys()]) if (k.startsWith(`${p.name} `)) know.delete(k); for (const [id, l] of [...lists]) if (l.owner === p) lists.delete(id) } return [r, p.name] },
}
/// All that the server says now, by the same names as in `know`.
async function told() {
  const out = new Map(); out.set('plugin v', (await admin.get(`/Plugins/${note}/Configuration`)).json?.v); out.set('plugin on', (await admin.get('/Plugins')).json?.find(p => p.Id === note)?.Status)
  for (const i of items) out.set(`about ${i.id}`, (await admin.item(i.id)).Overview)
  const users = (await admin.get('/Users')).json; for (const u of users) out.set(`user ${u.Name}`, true)
  for (const p of people) {
    if (!p.api) continue
    for (const [id, l] of lists) if (l.owner === p) { const r = await p.api.get(`/Playlists/${id}/Items?userId=${p.api.userId}`); out.set(`${p.name} list ${id}`, r.status === 404 ? 'gone' : r.json?.Items?.map(i => i.Id).join()) }
    const me = await p.api.get('/Users/Me'); out.set(`token ${p.api.token}`, me.status === 200); if (me.status !== 200) continue
    out.set(`${p.name} language`, me.json.Configuration.AudioLanguagePreference)
    out.set(`${p.name} app`, (await p.api.get(`/DisplayPreferences/usersettings?userId=${p.api.userId}&client=f`)).json?.CustomPrefs?.v)
    for (const i of (await p.api.items('recursive=true&includeItemTypes=Movie,Episode')).Items) { out.set(`${p.name} watched ${i.Id}`, i.UserData.Played); out.set(`${p.name} favourite ${i.Id}`, i.UserData.IsFavorite); out.set(`${p.name} place ${i.Id}`, i.UserData.PlaybackPositionTicks) }
  }
  return out
}
const wrong = (is, when) => { const bad = []
  for (const [k, may] of know) { const v = k.startsWith('user ') ? is.get(k) === true : is.get(k); if (v === undefined && !k.startsWith('user ')) continue; if (may.includes(undefined) || may.some(m => m === v)) continue; bad.push(`${k} is ${v}, not ${may.join(' or ')}`) }
  for (const p of people) if (p.api && is.get(`token ${p.api.token}`) !== true) bad.push(`${p.name} is signed out`)
  if (bad.length) find(`${when}: ${bad.slice(0, 6).join('; ')}`); return bad.length }

try {
  for (const end = Date.now() + seconds * 1000; Date.now() < end && finds < 5; rounds++) {
    log = []; const what = pick(Object.keys(FAULTS).filter(f => !['hanging', 'no watches'].includes(f))), percent = pick([100, 100, 50, 10])
    for (let n = 3 + below(12), from = below(4), to = from + 1 + below(8); n > 0; n--, steps++) {
      if (from-- === 0) { set(what, percent); log.push(`-- ${what}, ${percent} of 100`) } if (to-- === 0) { set(null, 0); log.push('-- works again') }
      const name = pick(Object.keys(STEPS)), who = pick(people.filter(p => p.api)); let got
      try { got = await Promise.race([STEPS[name](who), sleep(15000).then(() => { throw Error('no answer in 15 s') })]) } catch (e) { log.push(`${name}: ${e.message} ${e.cause?.code ?? ''}`); if (!server.running) break; if (what !== 'no handles') find(`${name} got no answer`); know.clear(); for (const p of people) if (!p.owner) p.api = undefined; continue }
      if (!got) continue
      if (got[0].status >= 400) refused++; log.push(`${who.name} ${name} ${got[1]}: ${got[0].status}`)
    }
    set(null, 0); log.push('-- works again')
    if (!server.running) { find('the server stopped'); break }
    const from = Date.now(); let saves = 0
    while (!saves && Date.now() < from + 5000) { saves = (await admin.post(`/DisplayPreferences/again?userId=${admin.userId}&client=f`, { CustomPrefs: { v: `${rounds}` } }).catch(() => ({}))).status < 300; if (!saves) await sleep(50) }
    if (!saves) { find('the disk works again, but 5 s later nothing can be saved'); break }
    slowest = Math.max(slowest, Date.now() - from); await sleep(50)
    const listed = async () => (await admin.movies('fields=Path')).Items.filter(i => i.Path.startsWith(join(films, 'New ')) && i.RunTimeTicks > 0).map(i => i.Path.slice(films.length + 1).split('/')[0]).sort().join(', ')
    const since = Date.now(); while (await listed() !== coming().join(', ') && Date.now() < since + 20000) await sleep(50)
    if (await listed() !== coming().join(', ')) { find(`20 s later the films are ${await listed()}, not ${coming().join(', ')}`); break }
    late = Math.max(late, Date.now() - since)
    const before = await told(); if (wrong(before, 'now')) break
    await server.restart()
    const after = await told(); if (wrong(after, 'after a restart')) break
    const changed = [...before].filter(([k, v]) => after.get(k) !== v).map(([k, v]) => `${k} was ${v}, is ${after.get(k)}`)
    if (changed.length) { find(`a restart changed ${changed.slice(0, 6).join('; ')}`); break }
    for (const p of people) if (!p.owner && p.pass.length === 1) { const r = await new Api(server.url, `check-${p.name}`).signIn(p.name, p.pass[0]); if (r.status !== 200) find(`after a restart ${p.name} can't sign in with ${p.pass[0]}: ${r.status}`) }
    if (verbose) console.log(log.join('\n'))
  }
  console.log(`\n${rounds} rounds, ${steps} steps, ${refused} refused, saving again after ${slowest} ms at most, films right after ${late} ms at most, ${finds} finds (seed ${seed})`)
} finally { set(null, 0); await server.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }) }
process.exit()
