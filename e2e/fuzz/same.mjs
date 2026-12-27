// Whether two builds of the server give the same answers, byte for byte. For what must change nothing, such as a new
// protocol that is off.
//   e2e/run.sh same OLD [NEW] [--for SECONDS] [--seed N] [--but WORDS] [--on] [--as NAME]
// OLD and NEW are programs, and NEW is build/peebee if it isn't given. Both get a copy of the same data and the same port,
// one after the other, and hear the same questions: every call in access.mjs by an administrator, a guest and a stranger,
// many of them with odd values and heads, some films, and the socket. Only what has to differ is made alike first: the
// time, and what is drawn anew each time, such as IDs, a code to sign in with, and suggestions. --but leaves out calls with these words, for what was changed on purpose.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { join, resolve } from 'node:path'
import { CALLS } from '../access.mjs'
// It asks for anything, so it never sees the library that all the tests share. Before lib.mjs, which reads this.
const library = mkdtempSync(join(tmpdir(), 'same-library-')); cpSync(process.env.MEDIA ?? '', library, { recursive: true }); process.env.MEDIA = library
const { NOWHERE, PASS, readyServer, sleep } = await import('../lib.mjs')

const args = process.argv.slice(2), take = (name, usual) => { const i = args.indexOf(`--${name}`); return i < 0 ? usual : args.splice(i, 2)[1] }
const seconds = +take('for', 60), seed = +take('seed', Date.now() % 1e9), but = take('but', '').split(',').filter(Boolean), from = process.env.FROM ?? '.'
// --on turns our own protocol on in the new one, and --as says what the app is called that asks.
const on = args.includes('--on') && args.splice(args.indexOf('--on'), 1).length > 0, called = take('as', 'same')
const programs = [args[0], args[1] ?? join(import.meta.dirname, '../../build/peebee')].map(p => p && resolve(from, p))
for (const p of programs) if (!p || !existsSync(p)) { console.error('say which programs: e2e/run.sh same OLD [NEW]'); process.exit(2) }
let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)]

// The data that both begin with is made by the old one, as with an update.
process.env.PEEBEE = programs[0]
const { server, admin } = await readyServer(), film = (await admin.movie('Long Drift')).Id, show = (await admin.show()).Id
await admin.post('/Users/New', { Name: 'guest', Password: PASS }); const guest = await admin.as('guest', 'guest')
for (const a of [admin, guest]) { await a.watchTo(film, 100); await a.favourite(show); await a.watched((await a.episodes())[0].Id) }
await admin.post('/Playlists', { Name: 'Evening', Ids: [film], UserId: admin.userId })
const known = new Set([film, show, NOWHERE, admin.userId, guest.userId, admin.token, guest.token]), note = async p => { for (const [id] of ((await admin.get(p)).text ?? '').matchAll(/\b[0-9a-f]{32}\b/g)) known.add(id) }
for (const p of ['/System/Info', '/UserViews', '/Items?recursive=true&fields=MediaSources', '/Users', '/Library/VirtualFolders']) await note(p)
await sleep(1500); await server.stop() // sleep: what is late is written
const kept = mkdtempSync(join(tmpdir(), 'same-')); cpSync(server.dir, join(kept, 'data'), { recursive: true })

/// The questions, all written down before anyone is asked: who, method, address, more head and body.
const who = { admin, guest, stranger: null }, questions = [], odd = ['', '0', '-1', '99999999999999999999', 'true', 'x', '%00', 'É', '*', 'a'.repeat(3000)], names = ['userId', 'startIndex', 'limit', 'fields', 'sortBy', 'sortOrder', 'recursive', 'includeItemTypes', 'searchTerm', 'ids', 'parentId', 'mediaSourceId', 'static', 'api_key', 'enableUserData']
const heads = [{}, {}, {}, { 'Accept-Encoding': 'gzip, br' }, { Range: 'bytes=0-99' }, { Range: 'bytes=x' }, { 'If-None-Match': '"x"' }, { Origin: 'http://elsewhere.example' }, { 'X-Forwarded-For': '203.0.113.7' }, { Accept: '*/*' }, { Upgrade: 'something', Connection: 'Upgrade, close' }, { 'User-Agent': 'An app' }, { Expect: '100-continue' }]
const ask = (n, method, path, head = {}, body) => questions.push({ n, method, path, head, body })
// Signing out, a new password and the like would end the sign-ins that all the others use.
const spared = /sessions\/logout|users\/password|users\/\*\/password|users\/\*$|startup|restore|backup|environment|system\/info\/storage|system\/logs|peebee\/report/
for (const [call, row] of Object.entries(CALLS)) {
  const method = call.split(' ')[0]; if (row.dry || method !== 'GET' && spared.test(call) || spared.test(call) && /environment|storage|logs|report|backup/.test(call) || but.some(b => call.includes(b))) continue
  for (const n of Object.keys(who)) { const me = who[n]?.userId ?? admin.userId, path = row.at({ me, film, show, none: NOWHERE }), b = typeof row.body === 'function' ? row.body({ me, film, show, none: NOWHERE }) : row.body; ask(n, method, path, {}, method === 'POST' ? b ?? {} : undefined) }
}
const plain = questions.length
for (const p of [`/Videos/${film}/stream?static=true`, `/Items/${film}/Images/Primary`, '/web/', '/web/nothing', '/nothing', `/items/${film.toUpperCase()}`, '//System//Info', '/System/Info/Public?x=%zz']) for (const h of heads) ask('admin', 'GET', p, h)

/// One question on a connection of its own, and all that comes back.
const tell = (port, q) => new Promise(done => {
  const got = [], s = net.connect(port, '127.0.0.1'), body = q.body === undefined ? '' : typeof q.body === 'string' ? q.body : JSON.stringify(q.body), api = who[q.n]
  const head = { Host: 'peebee.example', Connection: 'close', ...api ? { Authorization: `MediaBrowser Client="${called}", Device="same", DeviceId="same-${q.n}", Version="1", Token="${api.token}"` } : {}, ...body || q.method !== 'GET' ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}, ...q.head }
  const end = () => { clearTimeout(timer); s.destroy(); done(Buffer.concat(got)) }, timer = setTimeout(() => { got.push(Buffer.from('(no end within 5 s)')); end() }, 5000)
  s.on('data', d => got.push(d)); s.on('close', end); s.on('error', end); s.end === undefined || s.write(`${q.method} ${q.path} HTTP/1.1\r\n${Object.entries(head).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n${body}`)
})
/// The socket: how it opens, and what it says while somebody marks a film.
const socket = port => new Promise(done => {
  const got = [], s = net.connect(port, '127.0.0.1'); s.on('data', d => got.push(d)); s.on('error', () => {})
  s.write(`GET /socket?api_key=${admin.token}&deviceId=same-admin HTTP/1.1\r\nHost: peebee.example\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Extensions: permessage-deflate\r\nSec-WebSocket-Protocol: peebee\r\n\r\n`)
  setTimeout(async () => { for (const m of ['POST', 'DELETE']) { await tell(port, { n: 'admin', method: m, path: `/UserFavoriteItems/${film}?userId=${admin.userId}`, head: {}, body: m === 'POST' ? '' : undefined }); await sleep(400) } s.destroy(); done(Buffer.concat(got)) }, 500) // sleep: it may say something by itself
})
const began = Date.now()
const alike = (b, q) => {
  const raw = b.toString('latin1'), cut = raw.indexOf('\r\n\r\n'), head = raw.slice(0, cut < 0 ? undefined : cut), packed = /^content-encoding: (gzip|br)$/im.exec(head)?.[1]; let body = cut < 0 ? '' : raw.slice(cut + 4)
  // A time in it changes all of what is packed. What can't be unpacked stays as it is.
  if (packed) try { body = `(${packed}, unpacked)${(packed === 'br' ? brotliDecompressSync : gunzipSync)(b.subarray(cut + 4)).toString('latin1')}` } catch {}
  const calm = t => t.replace(/\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\b/g, id => known.has(id.replaceAll('-', '')) ? id : '(an ID)').replace(/\b20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?/g, t => Date.parse(t.replace(/(\.\d{3})\d*Z?$/, '$1Z')) > began - 120000 ? '(now)' : t)
  // The devices come by when each was seen last, which is noted only now and then. So their order says nothing.
  const inOrder = t => /^\/+devices(\?|$)/i.test(q?.path ?? '') ? [...t].sort().join('') + (t.includes('(now)') ? '(now)' : '') : t
  // Drawn by chance: noise to measure a line with, and films that one could watch.
  const chance = /BitrateTest|Suggestions/i.test(q?.path ?? '') && /^HTTP\/1\.1 200/.test(raw)
  // A task may still be running when one of them is asked.
  if (/^\/+ScheduledTasks/i.test(q?.path ?? '')) body = body.replace(/"State":"Running","CurrentProgressPercentage":[\d.]+/g, '"State":"Idle"')
  // So may saving what a scan found.
  if (/VirtualFolders/i.test(q?.path ?? '')) body = body.replaceAll('"RefreshStatus":"Active"', '"RefreshStatus":"Idle"')
  return { head: calm(head.replace(/^date: .*$/im, 'date: (now)')), body: chance ? '(chance)(now)' : inOrder(calm(body)).replace(/"Code":"\d{6}"/, '"Code":"(chance)"').replace(/_\d{14}_[0-9a-f]{32}\.log/, '_(now).log') }
}
const answers = []; let spent = 0
async function hear(program, list) {
  rmSync(server.dir, { recursive: true, force: true }); cpSync(join(kept, 'data'), server.dir, { recursive: true }); process.env.PEEBEE = program; await server.start(); await sleep(1500) // sleep: the first scan
  if (on && program === programs[1]) { await admin.post('/Peebee/Protocol', { On: true }); if (!(await admin.get('/Peebee/Protocol')).json?.On) throw Error('the protocol is not on') }
  const port = +new URL(server.url).port, out = [await socket(port)], t = Date.now(); for (const q of list) { out.push(await tell(port, q)); if (!server.running) break }
  spent = Date.now() - t; const alive = server.running; if (alive) await server.stop(); return { out, alive }
}
// The first turn says how many there is time for.
await hear(programs[0], questions); const each = Math.max(.3, spent / questions.length), more = Math.max(0, Math.floor(seconds * 1000 / 2 / each) - questions.length)
for (let i = 0; i < more; i++) { const q = questions[below(plain)], extra = Array.from({ length: below(4) }, () => `${pick(names)}=${encodeURIComponent(pick([...odd, film, show, admin.userId, guest.userId, 'Movie', 'SortName', '5']))}`).join('&'); if (q.method === 'DELETE' && /\/items$/i.test(q.path.split('?')[0])) continue; ask(pick(Object.keys(who)), q.method, extra ? `${q.path}${q.path.includes('?') ? '&' : '?'}${extra}` : q.path, pick(heads), q.method === 'POST' ? pick([q.body, {}, '', '[', 'null', { Name: 'x' }]) : undefined) }
for (const p of programs) answers.push(await hear(p, questions))
const [a, b] = answers, all = [{ n: 'admin', method: 'the', path: 'socket' }, ...questions], finds = new Map(); let same = 0
for (let i = 0; i < Math.min(a.out.length, b.out.length); i++) {
  const q = all[i], [x, y] = [alike(a.out[i], q), alike(b.out[i], q)]
  // How long an answer is may follow from an ID or a time in it, but only when what is in it was made alike.
  if (x.body === y.body) for (const z of [x, y]) if (/\((?:an ID|now)\)|"RefreshStatus"/.test(z.body)) z.head = z.head.replace(/^content-length: .*$/im, 'content-length: (alike)')
  if (x.head === y.head && x.body === y.body) { same++; continue }
  const key = `${q.method} ${q.path.split('?')[0].replace(/[0-9a-f]{32}/gi, '*')}`, at = x.head !== y.head ? ['head', x.head, y.head] : ['body', x.body, y.body], n = [...at[1]].findIndex((c, k) => c !== at[2][k]), k = Math.max(0, (n < 0 ? at[1].length : n) - 40)
  const f = finds.get(key) ?? { times: 0, first: `${q.n} ${q.method} ${q.path.slice(0, 160)} ${JSON.stringify(q.head ?? {})}\n    ${at[0]}, old: ${JSON.stringify(at[1].slice(k, k + 160))}\n    ${at[0]}, new: ${JSON.stringify(at[2].slice(k, k + 160))}` }; f.times++; finds.set(key, f)
}
for (const [k, f] of finds) console.log(`✖ ${k}, ${f.times} times\n    ${f.first}`)
for (const [k, x] of [['old', a], ['new', b]]) if (!x.alive) { console.log(`✖ the ${k} one stopped at question ${x.out.length - 1}`); finds.set(k, x) }
const print = o => { const h = createHash('sha256'); o.out.forEach((x, i) => h.update(alike(x, all[i]).body)); return h.digest('hex').slice(0, 12) }
console.log(`same: ${all.length} questions, ${same} answered alike (${print(a)} and ${print(b)}), ${finds.size} calls differ, seed ${seed}`)
rmSync(server.dir, { recursive: true, force: true }); rmSync(kept, { recursive: true, force: true }); rmSync(library, { recursive: true, force: true }); process.exit(finds.size ? 1 : 0)
