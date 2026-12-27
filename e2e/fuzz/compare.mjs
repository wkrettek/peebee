// Asks real Jellyfin and Peebee the same random questions and compares every field of the answers.
//   e2e/run.sh compare [--for SECONDS] [--seed N] [--only /Items] [--rude] ["/Items?limit=2" ...]
//   e2e/run.sh compare --lists [--for SECONDS] [--seed N]   the same for playlists, collections, and what is said about films
//   e2e/run.sh compare --kid [--for SECONDS] [--seed N]   as someone with limits, which depend on the seed
//   e2e/run.sh compare --changes [--for SECONDS] [--seed N]   the same random changes to both, and then what they know
// Questions are made from Jellyfin's description of its API, for the calls that Peebee answers. Each find is
// cut down to the shortest question that still differs, and shown once. --rude also sends nonsense.
// What is known, and why, is in known.mjs. IDs differ between the servers, so @Movie:Name stands for one.
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Api, MEDIA } from '../lib.mjs'
import { description } from '../apps/description.mjs'
import { CHANGED, IGNORED, KNOWN, LISTED, SKIP } from './known.mjs'

const here = dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1] }
const seconds = +flag('--for', 60), seed = +flag('--seed', Date.now() % 1e6), only = flag('--only', ''), taken = n => args.includes(n) && !!args.splice(args.indexOf(n), 1), rude = taken('--rude'), changes = taken('--changes'), kid = taken('--kid'), lists = taken('--lists')
let r = seed >>> 0; const random = n => { r = (r + 0x6D2B79F5) >>> 0; let t = r; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) % n }, pick = a => a[random(a.length)]
const doc = description()

// A small library with what sorts and filters care about: years, articles, accents, sizes, subtitles, ties.
const root = mkdtempSync(join(tmpdir(), 'compare-')), clip = n => join(MEDIA, 'movies', n, readdirSync(join(MEDIA, 'movies', n)).find(f => /\.(mp4|mkv)$/.test(f))), clips = ['A Green Sea (2005)', 'Long Drift (2010)', 'Red Tide (2019)', 'Deep Trench (2023)', 'Blue Reef (2021)'].map(clip)
const put = (from, ...to) => { const f = join(root, ...to); mkdirSync(dirname(f), { recursive: true }); copyFileSync(from, f); utimesSync(f, 1.6e9 + 86400 * put.n, 1.6e9 + 86400 * put.n++); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20) }; put.n = 0
const films = ['The Amber Coast (1984)', 'An Early Tide (1999)', 'Éclair Bay (2003)', 'Zebra Shoal (1984)', '12 Fathoms (1961)', '2 Fathoms (2015)', 'the lower case (2003)', 'Reef & Rock (2010)', "Kelp's End (2010)", 'Nameless', 'Ärger am Riff (1975)', 'Kelp (2020)', 'KELP Two (2021)', 'Long Name That Goes On And On Until It Is Rather Long (1999)']
films.forEach((n, i) => put(clips[i % 5], 'Films', n, `${n}${extname(clips[i % 5])}`)); for (const i of [0, 3, 7]) put(`${MEDIA}/movies/Red Tide (2019)/poster.jpg`, 'Films', films[i], 'poster.jpg')
mkdirSync(join(root, 'Films', films[4]), { recursive: true }); writeFileSync(join(root, 'Films', films[4], `${films[4]}.en.srt`), '1\n00:00:01,000 --> 00:00:03,000\nHello\n')
let episodes = 0; for (const [show, seasons] of [['Fin Tales (2020)', [3, 2]], ['The Tide Pool (2011)', [1]], ['Abyss', [2, 0, 2]]]) seasons.forEach((n, s) => { for (let e = 1; e <= n; e++) { episodes++; put(clips[e], 'Shows', show, `Season ${`${s + 1}`.padStart(2, '0')}`, `${show.replace(/ \(.*/, '')} S${`${s + 1}`.padStart(2, '0')}E${`${e}`.padStart(2, '0')}${extname(clips[e])}`) } })
const both = await Promise.all(['jellyfin', 'peebee'].map(target => new Promise((done, fail) => {
  const kid = spawn(process.execPath, [join(here, 'serve.mjs'), root, films.length, episodes], { env: { ...process.env, TARGET: target }, stdio: ['pipe', 'pipe', 'inherit'] }); let said = ''
  kid.stdout.on('data', d => { said += d; if (said.includes('\n')) { const s = JSON.parse(said); done({ target, kid, api: new Api(s.url, 'fuzz', s.token, s.user) }) } }); kid.on('exit', c => fail(Error(`${target} ended with ${c}`)))
})))
const quit = async () => { await Promise.all(both.map(b => new Promise(d => { b.kid.on('exit', d); b.kid.stdin.end() }))); rmSync(root, { recursive: true, force: true }) }

// A name for every ID, the same on both servers.
for (const b of both) {
  b.names = new Map([[b.api.userId, '@User']]); b.ids = new Map([['@User', b.api.userId]])
  const all = [...(await b.api.get(`/UserViews?userId=${b.api.userId}`)).json.Items, ...(await b.api.items('recursive=true&fields=Path')).Items]
  for (const i of all) { const name = `@${i.Type}:${i.Type === 'Season' ? `${i.SeriesName}/${i.IndexNumber}` : i.Name}`; b.names.set(i.Id, name); b.ids.set(name, i.Id) }
  const s = n => b.ids.get(n); let at = 0
  if (changes || lists) continue
  // What people write about films, so that there is something to filter and to forbid.
  let k = 0; for (const n of b.ids.keys()) {
    if (!/^@(Movie|Series):/.test(n) || k++ % 4 === 3) continue
    const d = (await b.api.get(`/Items/${s(n)}?userId=${b.api.userId}`)).json, genres = [['Drama'], ['Drama', 'Comedy'], [], ['Sea & Sand']][k % 4], says = { OfficialRating: ['G', 'R', '', 'PG-13', 'Odd'][k % 5], CommunityRating: [7.5, null, 3, 9.1][k % 4], CriticRating: [80, null][k % 2], Overview: k % 3 ? `About ${k}` : '', Tags: k % 5 ? [] : ['wet'], PremiereDate: k % 2 ? `20${10 + k % 9}-0${1 + k % 8}-01T00:00:00.0000000Z` : null }
    const r = await b.api.post(`/Items/${s(n)}`, { ...d, ...says, Genres: genres, GenreItems: genres.map(Name => ({ Name })), Studios: k % 3 ? [] : [{ Name: 'Reef House' }], People: k % 4 ? [] : [{ Name: 'Ann Eel', Type: 'Actor', Role: 'Cod' }, { Name: 'Bo Ray', Type: 'Director' }] }); if (r.status !== 204) throw Error(`${b.target}: editing ${n}: ${r.status}`)
  }
  if (kid) {
    // Somebody who sees only some of it asks all the questions.
    const k = (await b.api.post('/Users/New', { Name: 'kid', Password: 'Kid-Pass' })).json, tags = seed % 3 ? [] : ['wet'], views = (await b.api.get(`/UserViews?userId=${b.api.userId}`)).json.Items
    const r = await b.api.post(`/Users/${k.Id}/Policy`, { ...k.Policy, EnableAllFolders: seed % 2 === 0, EnabledFolders: seed % 2 ? [views.find(v => v.Name === 'Films').Id] : [], MaxParentalRating: 13, BlockedTags: tags, BlockUnratedItems: seed % 4 === 2 ? ['Movie', 'Series'] : [] }); if (r.status !== 204) throw Error(`${b.target}: limits: ${r.status}`)
    b.api = await b.api.as('kid', 'kid', 'Kid-Pass'); b.names.set(b.api.userId, '@User'); b.ids.set('@User', b.api.userId)
    const seen = (await b.api.items('recursive=true')).Items; console.log(`${b.target}: ${seen.length} for the kid`)
    continue
  }
  for (const n of ['@Movie:The Amber Coast (1984)', '@Movie:Kelp (2020)', '@Episode:Fin Tales S01E01']) await b.api.watched(s(n), true)
  for (const n of ['@Movie:Kelp (2020)', '@Movie:Nameless', '@Series:Abyss']) await b.api.favourite(s(n), true)
  for (const n of ['@Movie:An Early Tide (1999)', '@Episode:Abyss S01E01']) await b.api.watchTo(s(n), 60 + 10 * at++)
}
const labels = [...both[0].ids.keys()].filter(n => both[1].ids.has(n)), apart = [...both[0].ids.keys()].filter(n => !both[1].ids.has(n)).concat([...both[1].ids.keys()].filter(n => !both[0].ids.has(n)))
if (apart.length) console.log(`Only on one of them: ${apart.join(', ')}`)

const schemas = doc.components.schemas, plain = s => s.$ref ? schemas[s.$ref.split('/').pop()] : s.allOf ? plain(s.allOf[0]) : s
/// A value that fits a parameter, mostly one that means something for this library.
function value(name, schema) {
  const s = plain(schema)
  if (rude && !random(6)) return pick(['', '-1', '0', '99999999999', 'null', 'x', '%00', '1e3', '-0', ' ', ',', '*', "'", '\u00e9', 'a'.repeat(300), 'TRUE'])
  if (s.type === 'array') return Array.from({ length: 1 + random(random(3) ? 1 : 3) }, () => value(name, s.items)).join(',')
  if (s.enum) { const usual = { includeItemTypes: ['Movie', 'Series', 'Season', 'Episode'], excludeItemTypes: ['Movie', 'Series', 'Season', 'Episode'], mediaTypes: ['Video', 'Audio'], sortBy: ['SortName', 'ProductionYear', 'DateCreated', 'Runtime', 'PlayCount', 'DatePlayed', 'IsPlayed', 'IsFavoriteOrLiked', 'IndexNumber', 'ParentIndexNumber', 'SeriesSortName', 'Name', 'PremiereDate', 'CommunityRating', 'IsUnplayed', 'IsFolder'] }[name]; return pick(usual && random(5) ? usual : s.enum) }
  if (s.format === 'uuid') return name === 'userId' ? '@User' : random(12) ? pick(labels) : '0123456789abcdef0123456789abcdef'
  if (s.type === 'boolean') return pick(['true', 'false'])
  if (s.type === 'integer' || s.type === 'number') return `${pick({ startIndex: [0, 1, 3, 100], limit: [0, 1, 2, 5, 100], years: [1984, 2003, 2010, 2020, 1500], minWidth: [0, 640, 1280], maxWidth: [0, 320, 640, 5000], minCommunityRating: [5, 7.5, 9], minCriticRating: [50, 90], minHeight: [0, 360, 720], maxHeight: [0, 360, 5000], indexNumber: [1, 2], parentIndexNumber: [1, 3], season: [1, 2, 9] }[name] ?? [0, 1, 2, 10])}`
  if (s.format === 'date-time') return pick(['2001-01-01T00:00:00Z', '2015-06-01T00:00:00Z', '2099-01-01T00:00:00Z'])
  return pick({ searchTerm: ['kelp', 'the', 'fathoms', 'e', 'tide', 'S01', '2003', 'éclair', 'eclair', "'"], nameStartsWith: ['k', 'K', 'the', 'é', 'e', '1', 'z'], nameStartsWithOrGreater: ['k', 'M', '2'], nameLessThan: ['c', 'K', '2'], seriesStatus: ['Continuing'], genres: ['Drama', 'Comedy', 'drama', 'Sea & Sand', 'Drama|Comedy', 'x'], tags: ['wet', 'Wet', 'x'], officialRatings: ['R', 'G', 'PG-13', 'G|R', 'Odd'], studios: ['Reef House', 'x'], person: ['Ann Eel', 'Bo Ray', 'x'], maxOfficialRating: ['PG-13', 'G', 'R'], minOfficialRating: ['PG-13', 'R'], personTypes: ['Actor', 'Director'] }[name] ?? ['a', 'Drama', 'x'])
}
const calls = Object.entries(doc.paths).filter(([p, o]) => o.get && !SKIP.some(s => s.test(p)) && (!only || p === only)).map(([path, o]) => ({ path, params: (o.get.parameters ?? []) }))
/// Lists first, because every app leans on them.
const weights = calls.flatMap(c => Array(c.path === '/Items' ? 30 : c.params.length > 6 ? 4 : 1).fill(c))
function question() {
  const c = pick(weights), all = c.params.filter(p => p.in === 'query'), q = []
  const path = c.path.replace(/\{([^}]+)\}/g, (_, n) => { const p = c.params.find(x => x.name === n && x.in === 'path'); return encodeURIComponent(/^(itemId|videoId|seriesId|seasonId|routeItemId|mediaSourceId)$/.test(n) ? (n === 'seriesId' ? pick(labels.filter(l => l.startsWith('@Series'))) : pick(labels.filter(l => l !== '@User'))) : value(n, p?.schema ?? { type: 'string' })) })
  if (c.path === '/Items' && random(5)) q.push(['recursive', 'true'])
  for (let n = random(5); n >= 0 && all.length; n--) { const p = pick(all); if (!q.some(([k]) => k === p.name)) q.push([p.name, value(p.name, p.schema)]) }
  return { path, q }
}
const text = ({ path, q }) => decodeURIComponent(path) + (q.length ? `?${q.map(([k, v]) => `${k}=${v}`).join('&')}` : '')
/// Longest first, because one name can start another.
const byLength = labels.toSorted((a, b) => b.length - a.length), fill = (b, s) => byLength.reduce((s, l) => s.includes(l) ? s.replaceAll(l, b.ids.get(l)) : s, s)
const parse = s => { const [path, rest] = s.split(/\?(.*)/s); return { path: encodeURIComponent(path).replaceAll('%2F', '/'), q: rest ? rest.split(/&(?=\w+=)/).map(x => x.split(/=(.*)/s).slice(0, 2)) : [] } }

/// An answer with names for IDs, and without what may differ.
function tidy(b, v, key = '') {
  if (typeof v === 'string') return v.replace(/[0-9a-f]{32}/g, id => b.names.get(id) ?? (/^0123/.test(id) ? id : '(id)')).replaceAll(b.api.url, 'http://server')
  // 33.33333333333333 is 33.333333333333336.
  if (typeof v === 'number') return +v.toPrecision(12)
  if (Array.isArray(v)) return v.map(x => tidy(b, x, key))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !IGNORED.has(k)).map(([k, x]) => [k, tidy(b, x, k)]))
  return v
}
const label = i => i?.Type ? `${i.Type}:${i.Name}` : JSON.stringify(i)
/// The first ways in which two answers differ, as [where, what each says].
function differ(a, b, at = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return []
  if (Array.isArray(a) && Array.isArray(b)) {
    const [x, y] = [a, b].map(l => l.map(label)), gone = x.filter(n => !y.includes(n)), more = y.filter(n => !x.includes(n))
    if (gone.length || more.length) return [[`${at}[]`, `only Jellyfin: ${gone.slice(0, 4).join(', ') || '-'}; only Peebee: ${more.slice(0, 4).join(', ') || '-'}`]]
    if (x.join() !== y.join()) return [[`${at}[] order`, `${x.slice(0, 6).join(', ')} | ${y.slice(0, 6).join(', ')}`]]
    return a.flatMap((v, i) => differ(v, b[i], `${at}[]`))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => differ(a[k], b[k], `${at}.${k}`))
  return [[at || 'the answer', `${JSON.stringify(a)?.slice(0, 160)} | ${JSON.stringify(b)?.slice(0, 160)}`]]
}
let asked = 0
async function ask({ path, q }) {
  asked++
  const got = await Promise.all(both.map(b => b.api.get(encodeURI(fill(b, decodeURIComponent(path))) + (q.length ? `?${q.map(([k, v]) => `${k}=${encodeURIComponent(fill(b, v))}`).join('&')}` : ''))))
  const type = got.map(g => g.type.split(';')[0]), seen = new Set(), where = decodeURIComponent(path)
  const found = got[0].status !== got[1].status ? [['status', `${got[0].status} | ${got[1].status}`]] : got[0].status !== 200 ? [] : !got[0].json || !got[1].json ? (type[0] === type[1] ? [] : [['type', type.join(' | ')]]) : differ(...got.map((g, i) => tidy(both[i], g.json)))
  return found.filter(([w]) => !seen.has(w) && seen.add(w)).filter(([w, what]) => !KNOWN.some(k => k.where.test(w) && (!k.path || k.path.test(where)) && (!k.ask || k.ask.test(text({ path, q }))) && (!k.what || k.what.test(what))))
}
/// Drops every parameter that the difference doesn't need.
async function shrink(question, where) {
  let { path, q } = question
  for (let i = 0; i < q.length;) { const less = q.toSpliced(i, 1); if ((await ask({ path, q: less })).some(([w]) => w === where)) q = less; else i++ }
  for (let i = 0; i < q.length; i++) for (const part of q[i][1].includes(',') ? q[i][1].split(',') : []) { const less = q.toSpliced(i, 1, [q[i][0], part]); if ((await ask({ path, q: less })).some(([w]) => w === where)) { q = less; break } }
  return { path, q }
}
// ---- Changes ----
const lengths = new Map((await both[1].api.items('recursive=true&includeItemTypes=Movie,Episode')).Items.map(i => [both[1].names.get(i.Id), i.RunTimeTicks]))
// A few of each kind, so that things happen to the same ones.
const TOUCHED = ['@Movie:An Early Tide (1999)', '@Movie:The Amber Coast (1984)', '@Episode:Abyss S01E01', '@Episode:Abyss S01E02', '@Episode:Abyss S03E01', '@Season:Abyss/1', '@Series:Abyss', '@Episode:Fin Tales S01E02']
function change() {
  const of = pick(TOUCHED), length = lengths.get(of), at = length && Math.floor(length / 40) * random(41), playing = { ItemId: of, MediaSourceId: of, PlaySessionId: 'changes', CanSeek: true, PlayMethod: 'DirectPlay' }
  // Anything under 5 minutes is another matter: DIFF-10.
  const plays = length >= 3e9
  const now = plays ? pick([{ PositionTicks: at }, { PositionTicks: at }, { PositionTicks: `${at}` }, {}, { PositionTicks: null }]) : {}, u = 'userId=@User'
  return pick([
    ['POST', `/UserPlayedItems/${of}?${u}`], ['DELETE', `/UserPlayedItems/${of}?${u}`], ['POST', `/UserPlayedItems/${of}?${u}&datePlayed=2020-01-0${1 + random(9)}T00:00:00Z`], ['POST', `/UserFavoriteItems/${of}?${u}`], ['DELETE', `/UserFavoriteItems/${of}?${u}`],
    ...plays ? [['POST', '/Sessions/Playing', { ...playing, ...now }], ['POST', '/Sessions/Playing/Progress', { ...playing, ...now, IsPaused: !random(3) }], ['POST', '/Sessions/Playing/Progress', { ...playing, PositionTicks: at }], ['POST', '/Sessions/Playing/Stopped', { ...playing, ...now, ...random(5) ? {} : { Failed: true } }], ['POST', '/Sessions/Playing/Stopped', { ...playing, PositionTicks: at }]] : [],
    ['POST', `/UserItems/${of}/UserData?${u}`, pick([{ Played: true }, { Played: false }, { IsFavorite: true }, ...length ? [{ PlayCount: random(4) }] : [], ...plays ? [{ PlaybackPositionTicks: at }, { PlaybackPositionTicks: at, Played: true }] : []])],
  ])
}
const spell = ([method, path, body]) => `${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`
/// What is known of everything, and what to watch next.
async function known(b) {
  const u = `userId=${b.api.userId}`, all = (await b.api.items('recursive=true&includeItemTypes=Movie,Episode,Season,Series')).Items, o = {}
  for (const i of all) { const { Played, PlayCount, PlaybackPositionTicks, IsFavorite, UnplayedItemCount } = i.UserData; if (TOUCHED.includes(b.names.get(i.Id))) o[b.names.get(i.Id)] = lengths.has(b.names.get(i.Id)) ? { Played, PlayCount, PlaybackPositionTicks, IsFavorite } : { Played, IsFavorite, UnplayedItemCount } }
  for (const [name, path] of [['resume', `/UserItems/Resume?${u}&mediaTypes=Video`], ['next', `/Shows/NextUp?${u}`]]) o[name] = (await b.api.get(path)).json.Items.map(i => b.names.get(i.Id)).join(', ')
  return o
}
/// Does `list` to both, from the same beginning, and says what differs afterwards.
async function after(list) {
  asked++
  const answers = await Promise.all(both.map(async b => {
    for (const n of TOUCHED) { const id = b.ids.get(n); if (!lengths.has(n)) { await b.api.favourite(id, false); continue } await b.api.watched(id, false); await b.api.post(`/UserItems/${id}/UserData?userId=${b.api.userId}`, { IsFavorite: false, PlayCount: 0, PlaybackPositionTicks: 0, Played: false }) }
    const said = []; for (const [method, path, body] of list) { said.push((await b.api.call(method, fill(b, path), body && JSON.parse(fill(b, JSON.stringify(body))))).status); if (b.target === 'jellyfin') await new Promise(d => setTimeout(d, /Playing/.test(path) ? 120 : 0)) }
    return said
  }))
  const bad = answers[0].flatMap((s, i) => s === answers[1][i] ? [] : [['status', `${s} | ${answers[1][i]} for ${spell(list[i])}`]])
  // Jellyfin answers a report before it has saved it.
  let found; for (let i = 0; i < 6; i++) { const [a, b] = await Promise.all(both.map(known)); found = differ(a, b); if (!found.length) break; await new Promise(d => setTimeout(d, 150)) }
  return [...bad, ...found].filter(([w, what]) => !CHANGED.some(k => k.where.test(w) && (!k.what || k.what.test(what)) && (!k.done || list.some(c => k.done.test(spell(c))))))
}
async function compareChanges() {
  const seen = new Set()
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    let list = Array.from({ length: 1 + random(6) }, change); if (!(await after(list)).length) continue
    let left; for (let i = 0; i < list.length;) { const less = list.toSpliced(i, 1); if ((await after(less)).length) list = less; else i++ }
    left = await after(list); if (!left.length) continue
    const key = `${list.map(c => `${c[0]} ${c[1].replace(/@\w+:[^?/]*(\/\d)?/, m => m.split(':')[0])} ${Object.keys(c[2] ?? {}).filter(k => /Ticks|Failed|Play(ed|Count)/.test(k))}`).join('; ')} ${left.map(([w]) => w.replace(/@(\w+):[^.]*/, '$1')).join()}`
    if (seen.has(key)) continue
    seen.add(key); finds.set(key, list); process.exitCode = 1; console.log(`\n${list.map(spell).join('\n')}\n${left.slice(0, 6).map(([w, what]) => `   ${w}: ${what}`).join('\n')}`)
  }
  console.log(`\n${asked} days compared, ${finds.size} kinds of difference (seed ${seed})`)
}
// ---- Lists ----
const PUT = ['@Movie:An Early Tide (1999)', '@Movie:The Amber Coast (1984)', '@Movie:Kelp (2020)', '@Movie:Nameless', '@Episode:Abyss S01E01', '@Episode:Abyss S03E01', '@Series:Abyss', '@Season:Fin Tales/1'], SAID = PUT.slice(0, 4)
const NAMES = ['Qx one', 'Qx two', 'qx TWO', 'Qx (1999)', 'The Qx', 'Éqx & co'], some = (l, n) => Array.from({ length: random(n + 1) }, () => pick(l))
/// Something to do with lists. `@0` and `@1` are playlists, and `@2` is a collection; `entry` is a place in one.
function listChange() {
  const l = `@${random(3)}`, set = l === '@2', u = 'userId=@User', ids = some(PUT, 3), of = pick(SAID)
  return pick([
    ...Array(3).fill(set ? { make: l, call: ['POST', `/Collections?name=${encodeURIComponent(pick(NAMES.slice(0, 5)))}&ids=${ids.join()}`] } : { make: l, call: ['POST', '/Playlists', { Name: pick(NAMES), Ids: ids, UserId: '@User', MediaType: 'Video' }] }),
    ...Array(4).fill(set ? { call: ['POST', `/Collections/${l}/Items?ids=${ids.concat(pick(PUT)).join()}`] } : { call: ['POST', `/Playlists/${l}/Items?ids=${ids.concat(pick(PUT)).join()}&${u}`] }),
    ...Array(2).fill(set ? { call: ['DELETE', `/Collections/${l}/Items?ids=${pick(PUT)}`] } : { entry: random(4), call: ['DELETE', `/Playlists/${l}/Items?entryIds=@entry`] }),
    ...set ? [] : Array(3).fill({ entry: random(4), call: ['POST', `/Playlists/${l}/Items/@entry/Move/${random(5)}`] }),
    ...set ? [] : [{ call: ['POST', `/Playlists/${l}`, { Name: pick(NAMES) }] }, { call: ['POST', `/Playlists/${l}`, { Ids: ids }] }],
    { call: ['POST', `/UserFavoriteItems/${l}?${u}`] }, { call: ['POST', `/UserPlayedItems/${l}?${u}`] }, { call: ['DELETE', `/UserPlayedItems/${l}?${u}`] }, { call: ['POST', `/UserPlayedItems/${pick(PUT)}?${u}`] }, { call: ['DELETE', `/Items/${l}`] },
    ...Array(3).fill({ say: of, more: pick([{ Name: pick(NAMES) }, { Genres: some(['Drama', 'drama', 'Sea'], 2) }, { Tags: some(['wet', 'dry'], 2) }, { OfficialRating: pick(['R', 'G', '']) }, { ProductionYear: pick([1999, 2001, null]) }, { Overview: pick(['Of water.', '']) }, { CommunityRating: pick([7.5, null]) }, { ForcedSortName: pick(['zz', 'aa', '']) }, { PremiereDate: pick(['1999-05-01T00:00:00.0000000Z', null]) }, { Studios: some([{ Name: 'Reef House' }, { Name: 'Kelp' }], 2) }, { People: some([{ Name: 'Ann Eel', Type: 'Actor', Role: 'Cod' }, { Name: 'Bo Ray', Type: 'Director' }], 2) }]) }),
  ])
}
const tell = c => c.say ? `say of ${c.say}: ${JSON.stringify(c.more)}` : `${c.make ? `${c.make} = ` : ''}${spell(c.call)}${c.entry === undefined ? '' : ` (entry ${c.entry})`}`
const FIRST = new Map()
async function doLists(b, list) {
  const slot = new Map(), said = [], u = `userId=${b.api.userId}`, put = s => fill(b, s.replace(/@([0-2])(?=[/?"]|$)/g, (_, n) => slot.get(+n) ?? '0123456789abcdef0123456789abcdef'))
  const entries = async id => (await b.api.get(`/Playlists/${id}/Items?${u}`)).json?.Items ?? []
  for (const c of list) {
    if (c.say) { const id = b.ids.get(c.say), now = (await b.api.get(`/Items/${id}?${u}`)).json; said.push((await b.api.post(`/Items/${id}`, { ...now, ...c.more, ...c.more.Genres ? { GenreItems: c.more.Genres.map(Name => ({ Name })) } : {} })).status); continue }
    let [method, path, body] = c.call; path = put(decodeURIComponent(path))
    if (c.entry !== undefined) { const id = path.match(/Playlists\/(\w+)/)[1]; path = path.replace('@entry', (await entries(id))[c.entry]?.PlaylistItemId ?? '0123456789abcdef0123456789abcdef') }
    // One of the same name would take the old one's place there: DIFF-752.
    if (c.make && slot.has(+c.make[1])) { await b.api.del(`/Items/${slot.get(+c.make[1])}`); slot.delete(+c.make[1]) }
    const r = await b.api.call(method, encodeURI(path), body && JSON.parse(put(JSON.stringify(body)))); said.push(r.status)
    if (c.make && r.json?.Id) slot.set(+c.make[1], r.json.Id.replaceAll('-', ''))
  }
  return { slot, said }
}
async function knownLists(b, slot) {
  const u = `userId=${b.api.userId}`, o = {}, name = i => b.names.get(i.Id) ?? ([...slot].find(([, id]) => id === i.Id)?.[0] ?? i.Name), brief = i => ({ Name: i.Name, SortName: i.SortName, Overview: i.Overview || undefined, Tags: i.Tags, Genres: i.Genres, Studios: i.Studios?.map(s => s.Name), People: i.People?.map(p => `${p.Name} ${p.Type} ${p.Role ?? ''}`), OfficialRating: i.OfficialRating || undefined, CommunityRating: i.CommunityRating ?? undefined, ProductionYear: i.ProductionYear, PremiereDate: i.PremiereDate })
  for (const [n, id] of slot) {
    const r = await b.api.get(`/Items/${id}?${u}`); if (r.status !== 200) { o[`@${n}`] = r.status; continue }
    const i = r.json, inside = (await b.api.get(n === 2 ? `/Items?${u}&parentId=${id}` : `/Playlists/${id}/Items?${u}`)).json?.Items
    o[`@${n}`] = { Name: i.Name, Type: i.Type, ChildCount: i.ChildCount, MediaType: i.MediaType, Played: i.UserData?.Played, IsFavorite: i.UserData?.IsFavorite, UnplayedItemCount: i.UserData?.UnplayedItemCount, inside: inside?.map(name).join(', ') }
  }
  o.playlists = (await b.api.get(`/Items?${u}&recursive=true&includeItemTypes=Playlist&sortBy=SortName`)).json.Items.map(i => i.Name).join(', '); o.collections = (await b.api.get(`/Items?${u}&recursive=true&includeItemTypes=BoxSet&sortBy=SortName`)).json.Items.map(i => i.Name).join(', ')
  for (const n of SAID) o[n] = brief((await b.api.get(`/Items/${b.ids.get(n)}?${u}`)).json)
  o.order = (await b.api.get(`/Items?${u}&recursive=true&includeItemTypes=Movie&sortBy=SortName`)).json.Items.map(name).join(', '); o.found = (await b.api.get(`/Items?${u}&recursive=true&includeItemTypes=Movie&searchTerm=qx`)).json.Items.map(name).sort().join(', '); o.drama = (await b.api.get(`/Items?${u}&recursive=true&includeItemTypes=Movie&genres=Drama`)).json.Items.map(name).sort().join(', ')
  return o
}
async function afterLists(list) {
  asked++
  const made = await Promise.all(both.map(async b => {
    // From the same beginning: no lists, and the films as they were found.
    const u = `userId=${b.api.userId}`
    for (const i of (await b.api.get(`/Items?${u}&recursive=true&includeItemTypes=Playlist,BoxSet`)).json.Items) { await b.api.del(`/UserFavoriteItems/${i.Id}?${u}`); await b.api.del(`/Items/${i.Id}`) }
    for (const n of SAID) { const key = `${b.target} ${n}`, id = b.ids.get(n); if (!FIRST.has(key)) FIRST.set(key, (await b.api.get(`/Items/${id}?${u}`)).json); else if (b.dirty?.has(n)) await b.api.post(`/Items/${id}`, { ...FIRST.get(key), ForcedSortName: '', Genres: [], GenreItems: [], Studios: [], People: [], Tags: [], Overview: '', OfficialRating: '' }) }
    b.dirty = new Set(list.map(c => c.say).filter(Boolean)); for (const n of PUT) await b.api.watched(b.ids.get(n), false)
    return doLists(b, list)
  }))
  const bad = made[0].said.flatMap((s, i) => s === made[1].said[i] ? [] : [['status', `${s} | ${made[1].said[i]} for ${tell(list[i])}`]])
  let found; for (let i = 0; i < 8; i++) { const [x, y] = await Promise.all(both.map((b, k) => knownLists(b, made[k].slot))); found = differ(x, y); if (!found.length) break; await new Promise(d => setTimeout(d, 200)) }
  return [...bad, ...found].filter(([w, what]) => !LISTED.some(k => k.where.test(w) && (!k.what || k.what.test(what)) && (!k.done || list.some(c => k.done.test(tell(c))))))
}
async function compareLists() {
  const seen = new Set()
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    let list = Array.from({ length: 1 + random(7) }, listChange); if (!(await afterLists(list)).length) continue
    for (let i = 0; i < list.length;) { const less = list.toSpliced(i, 1); if ((await afterLists(less)).length) list = less; else i++ }
    const left = await afterLists(list); if (!left.length) continue
    const key = left.map(([w]) => w.replace(/@(\w+):[^.]*/, '$1')).join() + list.map(c => c.say ? `say ${Object.keys(c.more)}` : `${c.call[0]} ${c.call[1].replace(/@\w+:[^,?/&]*/g, '').replace(/\?.*|\d/g, '')}`).join()
    if (seen.has(key)) continue
    seen.add(key); finds.set(key, list); process.exitCode = 1; console.log(`\n${list.map(tell).join('\n')}\n${left.slice(0, 6).map(([w, what]) => `   ${w}: ${what}`).join('\n')}`)
  }
  console.log(`\n${asked} evenings compared, ${finds.size} kinds of difference (seed ${seed})`)
}
const finds = new Map(), show = (q, where, what) => console.log(`\n${text(q)}\n   ${where}: ${what}`)
try {
  if (changes) await compareChanges(); else if (lists) await compareLists(); else if (args.length) for (const s of args) { const q = parse(s); console.log(`\n${s}`); for (const [w, what] of await ask(q)) console.log(`   ${w}: ${what}`) } else {
    console.log(`seed ${seed}${rude ? ', rude' : ''}: ${calls.length} calls, ${labels.length} items`)
    const end = Date.now() + seconds * 1000
    while (Date.now() < end) {
      const q = question(); let found; try { found = await ask(q) } catch (e) { console.log(`\n${text(q)}\n   broke: ${e.message}`); process.exitCode = 1; if (/fetch failed/.test(e.message)) break; continue }
      for (const [where] of found.slice(0, 4)) {
        const small = await shrink(q, where), again = (await ask(small)).find(([w]) => w === where); if (!again) continue
        const key = `${decodeURIComponent(small.path).replace(/@(\w+):.*?(?=\/[A-Z][A-Za-z]+$|$)/g, '@$1')} ${/^(\.Items)?(\[\])?\.(?!Total|Start)/.test(where) ? '' : small.q.map(([k]) => k).sort()} ${where}`
        if (!finds.has(key)) { finds.set(key, small); show(small, ...again); process.exitCode = 1 }
      }
    }
    console.log(`\n${asked} questions asked of both, ${finds.size} kinds of difference (seed ${seed})`)
  }
} finally { await quit() }
process.exit()
