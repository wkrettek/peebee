// A crowd that does everything at the same moment, while films come and go.
//   e2e/run.sh crowd [--for SECONDS] [--seed N] [--people N] [--steady] [--verbose]
// Steady: it is never restarted. Long steady runs also check for slow leaks in the second half.
// Verbose: how each call was answered.
// Nobody may get a 500, wait for ever or bring the server down. After each rush everybody goes home, and then
// open files, threads, ffmpegs and memory have to be what they were after the first, and the server has to sleep.
// Whether each answer is right is for other tests: here nobody knows what the others are doing.
//
// To find what threads do to each other, run it on a server that watches for that. It is ten times slower:
//   blood build peebee.main --tsan -o /tmp/tsan && PEEBEE=/tmp/tsan e2e/run.sh crowd      (needs libclang-rt)
// A seed gives each person the same plans again, but not the same moments.
import { cpSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Api, MEDIA, deviceHeader, finishSetup, sleep, until } from '../lib.mjs'
import { Server } from '../server.mjs'

// ThreadSanitizer has a thread of its own.
const THREADS = process.env.PEEBEE?.includes('san') ? 13 : 12
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60), many = option('people', 12), RUSH = 20
// ONLY=play,mark leaves out all other plans, and CALM=1 what comes and goes on the disk, to see which of them does it.
const only = process.env.ONLY?.split(',')
const dice = s => { const next = () => { s = s + 0x6d2b79f5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }; const below = n => Math.floor(next() * n); return { below, pick: a => a[below(a.length)], one_in: n => below(n) === 0 } }
console.log(`seed ${seed}, ${many} people for ${seconds} s`)

const dir = mkdtempSync(join(tmpdir(), 'crowd-')), films = join(dir, 'films'), shows = join(dir, 'shows'), more = join(dir, 'more'), aside = join(dir, 'aside')
for (const d of [more, aside]) mkdirSync(d)
cpSync(`${MEDIA}/movies`, films, { recursive: true }); cpSync(`${MEDIA}/shows`, shows, { recursive: true })
// Long enough for previews, and with something of everything: two sounds and two kinds of subtitles.
const seed_clip = join(dir, 'clip.mkv'), words = join(dir, 'words.srt'); writeFileSync(words, Array.from({ length: 60 }, (_, i) => `${i + 1}\n00:0${i / 30 | 0}:${String(i * 2 % 60).padStart(2, '0')},000 --> 00:0${i / 30 | 0}:${String(i * 2 % 60 + 1).padStart(2, '0')},500\nLine ${i}\n`).join('\n'))
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=120', '-f', 'lavfi', '-i', 'sine=440:d=120', '-f', 'lavfi', '-i', 'sine=660:d=120', '-i', words, '-map', '0', '-map', '1', '-map', '2', '-map', '3', '-map', '3',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '72', '-c:a', 'aac', '-c:s:0', 'srt', '-c:s:1', 'ass', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=fin', '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=fin', seed_clip])
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=600x900', '-frames:v', '1', join(dir, 'poster.png')]); const poster = readFileSync(join(dir, 'poster.png')).toString('base64')
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=s=900x900', '-frames:v', '1', join(dir, 'face.png')]); const faces = [poster, readFileSync(join(dir, 'face.png')).toString('base64')]
for (let i = 0; i < 40; i++) { const n = `Extra ${i} (${1980 + i})`; mkdirSync(join(films, n)); linkSync(seed_clip, join(films, n, `${n}.mkv`)); if (i % 4 === 0) for (const p of ['poster', 'backdrop', 'logo', 'thumb']) copyFileSync(join(dir, 'poster.png'), join(films, n, `${p}.png`)) }
linkSync(seed_clip, join(more, 'Another (2001).mkv'))
// Films in two versions, and one with subtitles inside. The second version comes and goes.
const TWINS = [1, 2, 3].map(i => `Twin ${i} (201${i})`), second = n => join(films, n, `${n} - 720p.mp4`)
for (const n of TWINS) { mkdirSync(join(films, n)); linkSync(seed_clip, join(films, n, `${n} - 1080p.mkv`)); copyFileSync(`${MEDIA}/movies/Red Tide (2019)/Red Tide (2019).mp4`, second(n)) }

const found = new Map(), find = (what, detail = '') => { const e = found.get(what); if (e) e.n++; else { found.set(what, { n: 1, detail }); console.log(`FOUND ${what}\n${detail}`) } }
const server = await Server.fresh(); let said = ''
// The server's own output, whole: a report about two threads is longer than what `server.log` keeps.
const listen = () => server.proc.stderr.on('data', d => { said += d })
const reports = () => { for (const r of said.split(/={18}\n/)) if (r.includes('ThreadSanitizer')) find(r.match(/SUMMARY: (.*)/)?.[1].replace(/\$[0-9a-f]{32}/g, '') ?? 'a report of ThreadSanitizer', r.slice(0, 6000)); for (const l of said.split('\n')) if (/^peebee: (could not|database|system error)|panic|trap|SUMMARY: Addr/.test(l)) find(`it says: ${l.replace(/[0-9a-f]{32}|\/tmp\S*/g, '…')}`); said = '' }
listen(); await finishSetup(server.url)
// With pictures from the films themselves, which the other tests leave out.
const add = (name, kind, path) => owner.post(`/Library/VirtualFolders?name=${name}&collectionType=${kind}&refreshLibrary=false`, { LibraryOptions: { EnableRealtimeMonitor: true, PathInfos: [{ Path: path }] } })
const owner = await new Api(server.url).as('owner'), count = {}
for (const [n, kind, at] of [['Films', 'movies', films], ['Shows', 'tvshows', shows]]) await add(n, kind, at)
await owner.post('/Library/Refresh')
await until('the first scan', async () => (await owner.items('recursive=true&includeItemTypes=Movie,Episode')).Items.filter(i => i.RunTimeTicks > 0).length >= 51)

/// How long anyone may wait. Encoding, and a server that is being watched, take their time.
const PATIENCE = 60000
let open = true, away = false
async function call(a, method, path, body, { headers = {}, raw = false, leave = 0 } = {}) {
  if (away) return { status: 0 }
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), leave || PATIENCE), what = `${method} ${path.split('?')[0].replace(/[0-9a-f]{32}/g, '*').replace(/\d+/g, '#')}`
  const tally = count[what] ??= {}
  try {
    const r = await fetch(server.url + path, { method, signal: stop.signal, headers: { Authorization: deviceHeader(a.device, a.token), ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) })
    const b = Buffer.from(await r.arrayBuffer()); tally[r.status] = (tally[r.status] ?? 0) + 1
    // Only a queue for passwords may be full.
    if (r.status >= 500 && !(r.status === 503 && /Authenticate|Password/.test(path))) find(`${r.status} for ${what}`, `${path}\n${b.toString().slice(0, 300)}`)
    let json; if ((r.headers.get('content-type') ?? '').includes('json') && b.length) try { json = JSON.parse(b.toString()) } catch { find(`broken JSON from ${what}`, b.toString().slice(0, 500)) }
    return { status: r.status, text: b.length < 200000 ? b.toString() : '', json }
  } catch (e) {
    tally.left = (tally.left ?? 0) + 1
    if (e.name === 'AbortError') { if (!leave) find(`no answer in ${PATIENCE / 1000} s to ${what}`, path) } else if (!away) { await sleep(300); if (!away && !server.running) find('the server stopped', said.slice(-3000) || server.log) }
    return { status: 0 }
  } finally { clearTimeout(timer) }
}

const HLS = { Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }
const SORTS = ['SortName', 'Random', 'DateCreated', 'ProductionYear,SortName', 'DatePlayed', 'PlayCount', 'Runtime', 'IsFavoriteOrLiked']
/// Someone with a device. Their password is their own, and so is what they do next.
async function person(n) {
  const d = dice(seed + n * 7919), name = `person${n}`; let pass = 'first-Pass', a = null, items = [], sockets = []
  const signIn = async () => { const r = await call({ device: `device${n}` }, 'POST', '/Users/AuthenticateByName', { Username: name, Pw: pass }); if (r.json?.AccessToken) a = { device: `device${n}`, token: r.json.AccessToken, userId: r.json.User.Id }; else { a = null; await sleep(1500) } }
  const film = () => d.pick(items)?.Id
  const plans = {
    async list() { const r = await call(a, 'GET', `/Items?userId=${a.userId}&recursive=true&includeItemTypes=${d.pick(['Movie', 'Episode', 'Movie,Episode', 'Series'])}&sortBy=${d.pick(SORTS)}&sortOrder=${d.pick(['Ascending', 'Descending'])}&startIndex=${d.below(20)}&limit=${1 + d.below(60)}${d.pick(['', '&fields=MediaSources,Path', '&filters=IsUnplayed'])}`); const got = r.json?.Items?.filter(i => !i.IsFolder); if (got?.length) items = got },
    async look() { const id = film(); await Promise.all([`/Items/${id}?userId=${a.userId}`, `/Items/Latest?userId=${a.userId}`, `/Shows/NextUp?userId=${a.userId}`, `/UserItems/Resume?userId=${a.userId}`, `/Items?userId=${a.userId}&recursive=true&searchTerm=${d.pick(['ex', 'sea', 'fin', 'a'])}`, '/UserViews', '/Items/Counts'].map(p => call(a, 'GET', p))) },
    async posters() { await Promise.all(Array.from({ length: 1 + d.below(8) }, () => call(a, 'GET', `/Items/${film()}/Images/${d.pick(['Primary', 'Primary', 'Primary', 'Backdrop/0', 'Logo', 'Thumb'])}?fillWidth=${60 + d.below(500)}&fillHeight=${90 + d.below(700)}&quality=${d.pick([60, 90])}`))) },
    async previews() { await call(a, 'GET', `/Videos/${film()}/Trickplay/320/${d.one_in(6) ? 1 : 0}.jpg`, undefined, { leave: d.one_in(3) ? 1 + d.below(200) : 0 }) },
    async words() {
      const id = film(), all = (await call(a, 'GET', `/Items/${id}?userId=${a.userId}`)).json?.MediaSources ?? []; if (!all.length) return
      const from = d.pick(all), tracks = (from.MediaStreams ?? []).filter(t => t.Type === 'Subtitle').map(t => t.Index), one = () => d.one_in(8) ? d.below(9) : d.pick(tracks) ?? 0
      await Promise.all(Array.from({ length: 1 + d.below(3) }, () => call(a, 'GET', `/Videos/${id}/${from.Id}/Subtitles/${one()}/${d.pick([0, 0, 20000000])}/Stream.${d.pick(['vtt', 'srt', 'ass', 'js'])}`, undefined, { leave: d.one_in(5) ? 1 + d.below(50) : 0 })))
    },
    async face() {
      const mine = '/UserImage', others = `/UserImage?userId=${d.pick(ids)}`
      await d.pick([() => call(a, 'POST', mine, d.pick(faces), { raw: true, headers: { 'Content-Type': 'image/png' } }), () => call(a, 'DELETE', mine), () => Promise.all([mine, others, `${others}&fillWidth=${40 + d.below(400)}&quality=90`].map(p => call(a, 'GET', p)))])()
    },
    async mark() { await call(a, d.pick(['POST', 'DELETE']), `/${d.pick(['UserPlayedItems', 'UserFavoriteItems'])}/${film()}?userId=${a.userId}`) },
    async download() { const from = d.below(300000); await call(a, 'GET', `/Videos/${film()}/stream.mp4?static=true`, undefined, { headers: { Range: `bytes=${from}-${d.pick(['', from + d.below(200000)])}` }, leave: d.one_in(2) ? 1 + d.below(30) : 0 }) },
    async settings() { const r = await call(a, 'GET', '/Users/Me'); if (r.json?.Configuration) await call(a, 'POST', '/Users/Configuration', { ...r.json.Configuration, HidePlayedInLatest: d.one_in(2), SubtitleMode: d.pick(['Default', 'Always', 'None', 'Smart', 'OnlyForced']) }) },
    async socket() {
      if (sockets.length > 2 || d.one_in(3)) { sockets.pop()?.close(); return }
      const w = new WebSocket(`${server.url.replace('http', 'ws')}/socket?ApiKey=${a.token}&deviceId=${a.device}`); w.onerror = () => {}; w.onmessage = () => {}; sockets.push(w); if (d.one_in(2)) setTimeout(() => { try { w.send('{"MessageType":"KeepAlive"}') } catch { /* Closed already. */ } }, 50)
    },
    async play() {
      const id = film(), info = (await call(a, 'POST', `/Items/${id}/PlaybackInfo?userId=${a.userId}`, { DeviceProfile: { MaxStreamingBitrate: d.pick([400000, 8000000, 200000000]), DirectPlayProfiles: [], TranscodingProfiles: [HLS] } })).json
      const source = info?.MediaSources?.length ? d.pick(info.MediaSources) : null, url = source?.TranscodingUrl; if (!url) return
      const session = info.PlaySessionId, tell = (kind, at) => call(a, 'POST', `/Sessions/Playing${kind}`, { ItemId: id, MediaSourceId: source.Id, PositionTicks: Math.round(at * 1e7), PlaySessionId: session, CanSeek: true, PlayMethod: 'Transcode' })
      const parts = (r, base) => (r.text ?? '').split('\n').filter(l => l && !l.startsWith('#')).map(l => new URL(l.trim(), base)), at = u => u.pathname + u.search
      const master = new URL(server.url + url), [main] = parts(await call(a, 'GET', at(master)), master); if (!main) return
      const pieces = parts(await call(a, 'GET', at(main)), main); if (!pieces.length) return
      await tell('', 0); let here = 0
      for (let i = 0; i < 1 + d.below(8) && open; i++) {
        if (d.one_in(3)) here = d.below(pieces.length)
        await Promise.all([call(a, 'GET', at(pieces[Math.min(here++, pieces.length - 1)]), undefined, { leave: d.one_in(6) ? 1 + d.below(300) : 0 }), tell('/Progress', here * 3)])
      }
      // Some say goodbye, some only stop the stream, and some just vanish.
      if (d.one_in(2)) await tell('/Stopped', here * 3); if (d.one_in(3)) await call(a, 'DELETE', `/Videos/ActiveEncodings?deviceId=${a.device}&playSessionId=${session}`)
    },
    async password() { const next = `${d.pick(['second', 'third'])}-Pass`, r = await call(a, 'POST', '/Users/Password', { CurrentPw: pass, NewPw: next }); if (r.status === 204) pass = next },
    async leave() { await call(a, 'POST', '/Sessions/Logout'); a = null },
  }
  const often = ['list', 'list', 'look', 'look', 'posters', 'posters', 'previews', 'words', 'words', 'mark', 'mark', 'face', 'download', 'settings', 'socket', 'play', 'play', 'play'].filter(p => !only || only.includes(p))
  return {
    async rush() {
      while (open) {
        if (!a) { await signIn(); continue }
        const plan = !only && d.one_in(25) ? d.pick(['password', 'leave']) : items.length ? d.pick(often) : 'list'; await plans[plan](); if (d.one_in(3)) await sleep(d.below(50))
        if (a && d.one_in(20) && (await call(a, 'GET', '/Users/Me')).status === 401) a = null
      }
      for (const w of sockets.splice(0)) w.close()
    },
  }
}

const copies = join(server.dir, 'copies'), kept = () => existsSync(copies) ? readdirSync(copies).filter(f => f.endsWith('.db')) : []; let due = 0, read = 0
/// Every copy of the database is one that a server could start with, and there is a new one if it was time for it.
function whole() {
  for (const f of kept()) { read++; const db = new DatabaseSync(join(copies, f)); try { const [r] = db.prepare('PRAGMA integrity_check').all(), n = db.prepare('SELECT count(*) AS n FROM users').get().n; if (r.integrity_check !== 'ok' || n < many) find('a copy of the database is damaged', `${f}: ${r.integrity_check}, ${n} users`) } catch (e) { find('a copy of the database is damaged', `${f}: ${e.message}`) } finally { db.close() } }
  if (due && Date.now() > due + 10000 && !kept().some(f => statSync(join(copies, f)).mtimeMs > due - 1000)) find('no copy of the day', kept().join())
}

/// What comes, goes and changes on the disk, and what the owner does meanwhile.
async function weather(d) {
  let n = 0
  while (open) {
    const here = readdirSync(films).filter(f => f.startsWith('Extra')), one = here.length ? join(films, d.pick(here)) : null
    try {
      switch (d.below(12)) {
        case 0: { const name = `Extra ${1000 + n++} (${1980 + d.below(40)})`, at = join(aside, name); mkdirSync(at); linkSync(seed_clip, join(at, `${name}.mkv`)); renameSync(at, join(films, name)); break }
        case 1: if (here.length > 20) rmSync(one, { recursive: true }); break
        case 2: if (one) renameSync(one, join(films, `Extra ${2000 + n++} (1999)`)); break
        case 3: if (one) { copyFileSync(join(dir, 'poster.png'), join(one, 'poster.png')); utimesSync(join(one, 'poster.png'), n, ++n) } break
        case 4: if (one) writeFileSync(join(one, `${one.split('/').pop()}.en.srt`), `1\n00:00:01,000 --> 00:00:02,000\nHello ${n++}\n`); break
        case 5: await call(owner, 'POST', '/Library/Refresh'); break
        case 6: await call(owner, 'POST', `/Library/VirtualFolders?name=More&collectionType=movies&refreshLibrary=true&paths=${encodeURIComponent(more)}`, {}); await sleep(d.below(500)); await call(owner, 'DELETE', '/Library/VirtualFolders?name=More'); break
        case 7: { const n = d.pick(TWINS); if (existsSync(second(n))) utimesSync(second(n), n.length, Date.now() / 1000 - d.below(1e6)); break }
        case 9: { const n = d.pick(TWINS); if (existsSync(second(n))) rmSync(second(n)); else copyFileSync(`${MEDIA}/movies/Red Tide (2019)/Red Tide (2019).mp4`, second(n)); break }
        case 10: if (one) { const at = join(one, d.pick(['backdrop.png', 'logo.png', 'fanart.png'])); if (existsSync(at)) rmSync(at); else copyFileSync(join(dir, 'poster.png'), at) } break
        case 11: {
          // What somebody may see changes while they look at it, and back again.
          const who = d.pick(ids), u = (await call(owner, 'GET', `/Users/${who}`)).json, folders = (await call(owner, 'GET', '/Library/VirtualFolders')).json; if (!u?.Policy || !folders?.length) break
          await call(owner, 'POST', `/Users/${who}/Policy`, { ...u.Policy, EnableAllFolders: false, EnabledFolders: d.pick([[], [d.pick(folders).ItemId]]), EnableMediaPlayback: d.one_in(2), ...d.pick([{}, { MaxActiveSessions: 1 }, { EnableAllDevices: false, EnabledDevices: d.pick([[], ['device0']]) }]) }); await sleep(d.below(1500)); await call(owner, 'POST', `/Users/${who}/Policy`, u.Policy); break
        }
        case 8: { const r = await call(owner, 'POST', '/Users/New', { Name: `guest${n++}`, Password: 'guest-Pass' }); if (r.json?.Id) { await call({ device: 'guest' }, 'POST', '/Users/AuthenticateByName', { Username: r.json.Name, Pw: 'guest-Pass' }); await call(owner, 'DELETE', `/Users/${r.json.Id}`) } break }
      }
    } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'EEXIST' && e.code !== 'ENOTEMPTY') throw e }
    await sleep(d.below(400))
  }
}

/// Somebody who tidies up the pictures of all films and shows, a few at a time.
async function editor(d) {
  while (open) {
    const all = (await call(owner, 'GET', `/Items?userId=${owner.userId}&recursive=true&includeItemTypes=Movie,Series,Season,Episode&sortBy=Random&limit=4`)).json?.Items ?? []
    await Promise.all(all.map(async ({ Id }) => {
      const at = `/Items/${Id}/Images`, kind = d.pick(['Primary', 'Primary', 'Backdrop', 'Backdrop', 'Logo', 'Thumb', 'Banner', 'Art', 'Disc']), size = `${kind}?fillWidth=${60 + d.below(500)}&quality=90`
      await Promise.all([call(owner, 'POST', `${at}/${kind}`, d.pick(faces), { raw: true, headers: { 'Content-Type': 'image/png' } }), call(owner, 'GET', `${at}/${size}`), call(owner, 'GET', at)])
      await Promise.all([call(owner, 'GET', `${at}/${size}`), call(owner, 'GET', at), ...(d.one_in(2) ? [call(owner, 'DELETE', `${at}/${kind}${kind === 'Backdrop' ? `/${d.below(3)}` : ''}`)] : [])])
    }))
    await sleep(d.below(600))
  }
}

const ticks = () => { const f = readFileSync(`/proc/${server.proc.pid}/stat`, 'utf8').split(') ')[1].split(' '); return +f[11] + +f[12] }
const children = () => { try { return execFileSync('pgrep', ['-P', `${server.proc.pid}`], { encoding: 'utf8' }).trim().split('\n').length } catch { return 0 } }
const used = () => {
  const at = `/proc/${server.proc.pid}`, kb = +readFileSync(`${at}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1]
  return { files: readdirSync(`${at}/fd`).length, threads: readdirSync(`${at}/task`).length, ffmpegs: children(), mb: Math.round(kb / 1024), kb }
}

// Fit a line through the second half of a steady run. Give equal time equal
// weight even if some rushes took longer. Medians keep single spikes out.
function checkGrowth(samples, duration, report) {
  const bins = Array.from({ length: 8 }, () => []), width = duration / 2 / bins.length
  for (const sample of samples) {
    const i = Math.floor((sample.elapsed - duration / 2) / width)
    if (i >= 0) bins[Math.min(i, bins.length - 1)].push(sample)
  }
  if (bins.some(bin => bin.length < 3)) {
    console.log('Too few quiet measurements to check for slow leaks')
    return
  }
  const x = bins.map((_, i) => i - (bins.length - 1) / 2)
  const xx = x.reduce((sum, t) => sum + t * t, 0)
  for (const [key, unit] of [['kb', 'KiB'], ['files', 'files'], ['threads', 'threads']]) {
    const y = bins.map(bin => bin.map(s => s[key]).sort((a, b) => a - b)[bin.length >> 1])
    // Require a rise in both halves. A one-off step to a new level isn't a leak.
    if (y[3] <= y[0] || y[7] <= y[4]) continue
    const mean = y.reduce((a, b) => a + b) / y.length
    const slope = y.reduce((sum, v, i) => sum + x[i] * (v - mean), 0) / xx
    const variation = y.reduce((sum, v) => sum + (v - mean) ** 2, 0)
    // A trend must explain at least 80% of the variation (R²).
    if (slope > 0 && slope * slope * xx >= 0.8 * variation) {
      report(`steady growth in ${key === 'kb' ? 'memory' : key}`,
        `${(slope * 3600000 / width).toPrecision(3)} ${unit}/h, second-half medians: ${y.join(', ')}`)
    }
  }
}

for (let n = 0; n < many; n++) { const r = await owner.post('/Users/New', { Name: `person${n}`, Password: 'first-Pass' }); if (r.status !== 200) throw Error(`adding a person: ${r.status}`) }
const ids = (await owner.get('/Users')).json.filter(u => u.Name.startsWith('person')).map(u => u.Id), people = await Promise.all(Array.from({ length: many }, (_, n) => person(n))), d = dice(seed)
const steady = process.argv.includes('--steady'), samples = [], start = performance.now(), end = start + seconds * 1000
let first, last, rushes = 0
try {
  while (performance.now() < end && server.running) {
    open = true; const rush = [...people.map(p => p.rush()), ...(process.env.CALM ? [] : [weather(d), editor(dice(seed + 1))])]
    await sleep(Math.min(RUSH * 1000, Math.max(3000, end - performance.now()))); rushes++
    if (!steady && d.one_in(3)) {
      // It is stopped in the middle of everything. It has to end by itself, and come back with everyone still signed in.
      away = true; server.proc.kill('SIGTERM'); const code = await Promise.race([server.exited, sleep(PATIENCE).then(() => 'never')])
      if (code !== 0) find(`asked to stop, it ended with ${code}`, said.slice(-3000)); open = false; await Promise.all(rush); reports()
      if (code === 'never') { server.proc.kill('SIGKILL'); await server.exited }
      whole()
      // The copy of the day is due a second after the start, when everybody is back.
      if (d.one_in(2)) rmSync(copies, { recursive: true, force: true }); else for (const f of kept()) utimesSync(join(copies, f), Date.now() / 1000 - 90000, Date.now() / 1000 - 90000)
      await server.start(); listen(); away = false; first = undefined; due = Date.now() + 1000
      if ((await owner.get('/Users/Me')).status !== 200) find('the owner was signed out by a restart')
      continue
    }
    open = false; await Promise.all(rush); reports(); if (!server.running) break; whole()
    // Home time. ffmpegs of those who vanished are given a minute and a half, as in `media.blood`.
    let now; for (let i = 0; i < 100; i++) { now = used(); if (!now.ffmpegs && now.threads <= THREADS && now.files <= (first?.files ?? 1e9)) break; await sleep(1000) }
    const t = ticks(); await sleep(3000); const busy = ticks() - t; now = used(); console.log(`rush ${rushes}: ${JSON.stringify(now)}, ${busy} ticks in 3 s`)
    if (busy > 3) find('it does not sleep when everyone has gone', `${busy} ticks in 3 s`)
    if (now.ffmpegs) find('an ffmpeg is left behind')
    if (first && now.files > first.files + 2) find('files stay open', `${JSON.stringify(first)} and then ${JSON.stringify(now)}\n${readdirSync(`/proc/${server.proc.pid}/fd`).length}`)
    // Blood keeps a few for the next time.
    if (now.threads > THREADS) find('threads stay', JSON.stringify(now))
    if (first && now.mb > first.mb + 20) find('memory does not come back', `${JSON.stringify(first)} and then ${JSON.stringify(now)}`)
    if (steady) samples.push({ elapsed: performance.now() - start, ...now })
    first ??= now; last = now
  }
  if (steady && server.running) checkGrowth(samples, end - start, find)
  if (!server.running) find('the server stopped', said.slice(-6000) || server.log)
  // The helpers leave half a minute after their last work, and the server gives back what they used.
  else if (first) { await sleep(45000); last = used(); console.log(`after a rest: ${JSON.stringify(last)}`); if (last.mb > 30 && !process.env.PEEBEE?.includes('san')) find('it holds more than PERF-3 allows after everyone has gone', JSON.stringify(last)) }
} finally { open = false; reports(); await server.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }) }
// What each call was answered, because one that is always refused tests nothing.
if (process.argv.includes('--verbose')) for (const [what, t] of Object.entries(count).sort()) console.log(`${what.padEnd(48)} ${Object.entries(t).map(([k, n]) => `${k}: ${n}`).join(', ')}`)
console.log(`${read} copies of the database read`)
console.log(`${Object.values(count).flatMap(t => Object.values(t)).reduce((a, b) => a + b, 0)} requests in ${rushes} rushes; ${JSON.stringify(first)} at first, ${JSON.stringify(last)} at the end`)
for (const [what, { n }] of found) console.log(`${String(n).padStart(5)}  ${what}`)
console.log(found.size ? `${found.size} finds with --seed ${seed}` : 'nothing found'); process.exit(found.size ? 1 : 0)
