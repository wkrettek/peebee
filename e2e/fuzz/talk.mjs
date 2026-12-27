// Our own protocol (PROTO-5 to PROTO-8), by a client of its own that is written from its description alone. The old way is
// the judge: whatever is asked over the socket is asked by HTTP too, right before or after, by the same person, and both have
// to say the same, also while that person's rights change. Answers come in parts, of which not a byte more may come than was
// allowed. And messages are broken in every way, which has to end that socket, for the right reason, and nothing else.
//   e2e/run.sh talk [--for SECONDS] [--seed N]
import { randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
process.env.TARGET = 'peebee'
// It changes things, so the library is a copy.
const library = mkdtempSync(join(tmpdir(), 'talk-library-')); cpSync(process.env.MEDIA ?? '', library, { recursive: true }); process.env.MEDIA = library
const { NOWHERE, PASS, deviceHeader, readyServer, sleep, until } = await import('../lib.mjs'), { CALLS } = await import('../access.mjs')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60); let state = seed
const below = n => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n) }, pick = a => a[below(a.length)]
const { server, admin } = await readyServer(), film = (await admin.movie('Long Drift')).Id, show = (await admin.show()).Id
const { json: { Id: guestId, Policy } } = await admin.post('/Users/New', { Name: 'guest', Password: PASS }), guest = await admin.as('guest', 'guest'); let bars = 0; await admin.post('/Peebee/Protocol', { On: true })
// Something to read, or 32 answers wouldn't make a megabyte.
const own = (await admin.get(`/Items/${film}?userId=${admin.userId}`)).json; await admin.post(`/Items/${film}`, { ...own, Overview: 'Deep water. '.repeat(12000) })
const views = (await admin.get('/UserViews')).json.Items.map(v => v.Id), films = (await admin.movies()).Items.map(i => i.Id), known = [film, show, NOWHERE, admin.userId, guestId, ...views, ...films]
let faults = 0, asked = 0, parts = 0, broken = 0, changes = 0, closed = {}; const statuses = {}
const fault = (what, more = '') => { faults++; console.log(`✖ ${what}\n    ${more}`.slice(0, 1200)) }

// ---- The client.
const GET = 1, POST = 2, DELETE = 3, MB = 1048576
const frame = (data, op = 2, { mask = true, fin = true } = {}) => { const key = randomBytes(4), n = data.length, head = n < 126 ? Buffer.from([n]) : n < 65536 ? Buffer.from([126, n >> 8, n & 255]) : (() => { const b = Buffer.alloc(9); b[0] = 127; b.writeBigUInt64BE(BigInt(n), 1); return b })(); if (mask) head[0] |= 128; return Buffer.concat([Buffer.from([(fin ? 128 : 0) | op]), head, ...mask ? [key] : [], mask ? Buffer.from(data.map((x, i) => x ^ key[i & 3])) : data]) }
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }, u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 65535); return b }
const ask = (number, method, path, body = Buffer.alloc(0), packed = 0, long = Buffer.byteLength(path)) => Buffer.concat([Buffer.from([2]), u32(number), Buffer.from([packed, method]), u16(long), Buffer.from(path), Buffer.from(body)])
class Line {
  static async open(who) {
    const l = Object.assign(new Line(), { who, last: 0, room: MB, got: new Map(), code: 0, over: false, rest: Buffer.alloc(0), hello: 0 }), u = new URL(server.url)
    await new Promise((yes, no) => { const r = request({ hostname: u.hostname, port: u.port, path: '/socket', agent: false, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': 13, 'sec-websocket-key': randomBytes(16).toString('base64'), 'sec-websocket-protocol': 'peebee.1', authorization: deviceHeader(who.device, who.token) } }); r.on('response', a => { a.resume(); no(Error(`no socket: ${a.statusCode}`)) }); r.on('error', no); r.end(); r.on('upgrade', (a, s, first) => { l.s = s; s.on('data', d => l.hear(d)); s.on('error', () => {}); for (const e of ['close', 'end']) s.on(e, () => { l.over = true }); if (first.length) l.hear(first); yes() }) }); return l
  }
  hear(d) {
    this.rest = Buffer.concat([this.rest, d])
    for (;;) {
      const b = this.rest; if (b.length < 2) return; let n = b[1] & 127, at = 2; if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); at = 4 } else if (n === 127) { if (b.length < 10) return; n = Number(b.readBigUInt64BE(2)); at = 10 } if (b.length < at + n) return
      const data = b.subarray(at, at + n), op = b[0] & 15; this.rest = b.subarray(at + n); if (op === 8) { this.code = n >= 2 ? data.readUInt16BE(0) : 1005; continue } if (op === 9 || op === 10) continue
      if (op !== 2 || !(b[0] & 128)) { fault(`a message of kind ${op}`); continue } this.message(data)
    }
  }
  message(m) {
    if (m[0] === 1) { if (this.hello++ || this.got.size) fault('a second Hello, or a late one'); if (m.length !== 3 || m.readUInt16LE(1) !== 1) fault('an odd Hello', m.toString('hex')); return }
    if (m[0] !== 3) return fault(`what is a message ${m[0]}?`)
    const n = m.readUInt32LE(1), flags = m[5]; let at = 6, a = this.got.get(n); parts++
    if (flags & 1) { if (!a || a.begun) return fault(`${n} begins, but ${a ? 'has begun' : "wasn't asked"}`); a.begun = true; a.status = m.readUInt16LE(6); a.kind = m.subarray(9, 9 + m[8]).toString(); a.packed = !!(flags & 4); at = 9 + m[8] } else if (!a?.begun || a.done) return fault(`a part of ${n} that ${a?.done ? 'is over' : "hasn't begun"}`)
    const body = m.subarray(at); if (body.length > 16384) fault(`a part of ${body.length} bytes`); this.room -= body.length; if (this.room < 0) fault(`${-this.room} bytes more than may come`); if (a.dropped) a.late = (a.late ?? 0) + body.length
    a.all.push(body); if (flags & 2) a.done = true
  }
  say(m, how) { this.s.write(frame(m, 2, how)) }
  more(n) { this.room += n; this.say(Buffer.concat([Buffer.from([5]), u32(n)])) }
  ask(method, path, body, packed = 0) { const n = this.last += 1 + (below(5) === 0 ? below(1000) : 0), a = { path, all: [] }; this.got.set(n, a); this.say(ask(n, method, path, body, packed)); return [n, a] }
  /// Waits for a whole answer, and lets more come when half of what may is used, as an app does.
  async call(method, path, body, packed) { const [n, a] = this.ask(method, path, body, packed); await until(`the answer to ${path.slice(0, 200)}`, () => { if (this.over) throw Error(`the socket is over: ${this.code}`); if (this.room < MB / 2) this.more(MB / 2); return a.done }, 8000); this.got.delete(n); return this.whole(a) }
  whole(a) { const all = Buffer.concat(a.all); return { status: a.status, kind: a.kind, packed: a.packed, body: (a.packed ? gunzipSync(all) : all).toString('latin1') } }
  close() { this.s.destroy() }
}
const by = async (who, method, path, body) => { const r = await who.call(['', 'GET', 'POST', 'DELETE'][method], path, body === undefined ? undefined : body, { raw: true }); return { status: r.status, kind: r.type, body: r.buf.toString('latin1') } }
// What is drawn anew each time, and when something was done.
const began = Date.now(), calm = t => t.replace(/\b20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?/g, d => Date.parse(d.replace(/(\.\d{3})\d*Z?$/, '$1Z')) > began - 120000 ? '(now)' : d)
const alike = (a, b, path) => a.status === b.status && a.kind === b.kind && (/sortBy=[^&]*Random/i.test(path) || calm(a.body) === calm(b.body))
const same = (what, a, b, path) => { statuses[a.status] = (statuses[a.status] ?? 0) + 1; if (!alike(a, b, path)) { const [x, y] = [calm(a.body), calm(b.body)], k = Math.max(0, [...x].findIndex((c, i) => c !== y[i]) - 40); fault(`${what}: ${path.slice(0, 300)}`, `ours ${a.status} ${a.kind} ${x.length}: ${x.slice(k, k + 160)}\n    HTTP ${b.status} ${b.kind} ${y.length}: ${y.slice(k, k + 160)}`) } }

// ---- What is asked.
const M = { GET, POST, DELETE }, talks = Object.entries(CALLS).filter(([, r]) => r.talks).map(([c]) => c.split(' ')), others = Object.entries(CALLS).filter(([c, r]) => !r.talks && /^(GET|POST|DELETE) /.test(c) && !r.dry).map(([c]) => c.split(' '))
const odd = ['', '0', '-1', '1', '5', '99999999999999999999', 'true', 'false', 'x', '%00', '%C3%89', '%', '%zz', '*', '+', 'a'.repeat(2000), 'Movie', 'Series', 'Episode', 'SortName', 'Random', 'DateCreated,SortName', 'Descending', 'Overview,MediaSources,People', 'Primary'], names = ['userId', 'startIndex', 'limit', 'fields', 'sortBy', 'sortOrder', 'recursive', 'includeItemTypes', 'parentId', 'searchTerm', 'isPlayed', 'isFavorite', 'ids', 'filters', 'enableImages', 'enableUserData', 'seasonId', 'season', 'years', 'genres', 'nameStartsWith', 'mediaTypes', 'enableResumable', 'datePlayed', 'x']
const path = (p, who) => { let s = '/' + p.replace(/\*/g, () => below(6) ? pick([film, show, who.userId, pick(known), pick(known)]) : pick([NOWHERE, film.toUpperCase()])); if (below(8) === 0) s = pick([s.toUpperCase(), s + '/', s.replaceAll('/', '//')]); const q = Array.from({ length: below(5) }, () => `${pick(names)}=${below(3) ? pick(odd) : pick(known)}`); return s + (q.length ? `?${q.join('&')}` : '') }
const lines = new Map(), line = async who => { let l = lines.get(who); if (!l || l.over) lines.set(who, l = await Line.open(who)); return l }
const put = [film, ...films.slice(0, 3)], reset = async who => { for (const id of put) { await who.call('DELETE', `/UserPlayedItems/${id}?userId=${who.userId}`); await who.call('DELETE', `/UserFavoriteItems/${id}?userId=${who.userId}`) } }, stand = async who => JSON.stringify((await who.get(`/Items?recursive=true&ids=${put}&userId=${who.userId}`)).json?.Items?.map(i => i.UserData))
const STEPS = {
  async question() { const who = pick([admin, guest]), [m, p] = pick(talks.filter(t => t[0] === 'GET')), q = path(p, who), l = await line(who), packed = below(2), first = below(2), a = first ? await l.call(GET, q, undefined, packed) : null, b = await by(who, GET, q), c = a ?? await l.call(GET, q, undefined, packed); asked++; same('a question', c, b, q) },
  // The same change from the same beginning, one after the other.
  async change() {
    const who = pick([admin, guest]), [m, p] = pick(talks.filter(t => t[0] !== 'GET')), id = pick(put), q = '/' + p.replace('*', id) + (below(3) ? `?userId=${who.userId}` : ''), body = p.startsWith('sessions') ? JSON.stringify({ ItemId: pick([id, id, NOWHERE, 'x']), MediaSourceId: id, PositionTicks: pick([0, 3e9, 1e9, -5]), PlaySessionId: 'talk', CanSeek: true }) : p.endsWith('userdata') ? pick([JSON.stringify({ PlaybackPositionTicks: 1e9 }), JSON.stringify({ Played: true }), '{}', '[]', '{"Played":', '']) : undefined, l = await line(who), res = []
    for (const way of ['ours', 'http']) { await reset(who); const r = way === 'ours' ? await l.call(M[m], q, body, below(2)) : await by(who, M[m], q, body === '' ? undefined : body); res.push([r, calm(await stand(who))]) } changes++; same(`a change with ${(body ?? 'nothing').slice(0, 80)}`, res[0][0], res[1][0], q); if (res[0][1] !== res[1][1]) fault(`${m} ${q} left another state`, `ours ${res[0][1].slice(0, 300)}\n    HTTP ${res[1][1].slice(0, 300)}`)
  },
  async 'not this way'() { const who = pick([admin, guest]), [m, p] = pick(others), q = '/' + p.replace(/[*#]/g, () => pick([film, NOWHERE])), r = await (await line(who)).call(M[m], q, m === 'POST' ? '{}' : undefined); if (r.status !== 421) fault(`${m} ${q} is answered this way: ${r.status}`) },
  async 'a right that changes'() {
    const some = views.filter(() => below(2)), p = { ...Policy, EnableAllFolders: below(3) === 0, EnabledFolders: some, IsDisabled: below(5) === 0, EnableMediaPlayback: below(2) === 0 }, l = await line(guest); if (l.over) return; const r = await admin.post(`/Users/${guestId}/Policy`, p); if (r.status !== 204) return fault(`the right didn't change: ${r.status}`)
    // Barred, their sign-in is over, and so is the socket. Let in again, they sign in anew.
    if (p.IsDisabled) { bars++; await until('', () => l.over, 3000).catch(() => fault('barred, and the socket stays')); const h = await by(guest, GET, '/Users/Me'); if (h.status !== 401) fault(`barred, and by HTTP it is ${h.status}`); await admin.post(`/Users/${guestId}/Policy`, { ...p, IsDisabled: false }); Object.assign(guest, await admin.as('guest', 'guest')); return }
    for (const q of ['/UserViews', `/Items/${film}`, '/Items?recursive=true&limit=5', '/Users/Me']) same('after a right has changed', await l.call(GET, q), await by(guest, GET, q), q)
  },
  async 'many at once'() {
    const who = pick([admin, guest]), l = await line(who), all = []; for (let i = 2 + below(28); i--;) { const q = pick(['/Items?recursive=true&fields=Overview,MediaSources,MediaStreams,People,Path', '/Users/Me', '/UserViews', `/Items/${film}`, `/Shows/${show}/Episodes`]); all.push([q, ...l.ask(GET, q, undefined, below(2))]) }
    const gone = all.filter(() => below(5) === 0); for (const [, n, a] of gone) { a.dropped = true; l.say(Buffer.concat([Buffer.from([4]), u32(n)])) } const left = all.filter(x => !gone.includes(x)); await until('all of them', () => { if (l.over) throw Error(`the socket is over: ${l.code}`); if (l.room < MB / 2) l.more(MB / 2); return left.every(([, , a]) => a.done) }, 15000); for (const [q, n, a] of left) { l.got.delete(n); asked++; same('one of many', l.whole(a), await by(who, GET, q), q) }
  },
  // Not a byte more than was allowed, and all of it.
  async 'to the byte'() {
    const l = await Line.open(admin), q = '/Items?recursive=true&fields=Overview,MediaSources,MediaStreams,People,Path', want = (await by(admin, GET, q)).body.length, all = []; let n = 0; while (n * want < MB + 200000 && n < 32) { all.push(l.ask(GET, q)); n++ } if (n * want < MB) return fault(`${n} answers of ${want} bytes are no megabyte, so nothing is tried here`)
    await until('the megabyte', () => l.room === 0, 8000).catch(() => fault(`${l.room} bytes of the megabyte don't come`)); for (let i = 0; i < 4; i++) { const more = pick([1, 7, 100, 16384, 16385]); l.more(more); await until('a little more', () => l.room === 0 || all.every(([, a]) => a.done), 3000).catch(() => fault(`of ${more} more, ${l.room} don't come`)) } await sleep(50); l.close() // sleep: to see that no more comes
  },
  async broken() {
    broken++; const l = await Line.open(guest), good = ask(5, GET, '/Users/Me'), [why, ...said] = pick([[1002, Buffer.alloc(0)], [1002, Buffer.from([below(2) ? 1 : 3, 1, 0, 0, 0])], [1002, Buffer.from([6 + below(250), 1, 0, 0, 0])], [1002, good.subarray(0, 1 + below(8))], [1002, ask(1, pick([0, 4, 255]), '/Users/Me')], [1002, ask(1, GET, '/Users/Me', '', 0, 5000)], [1002, good, good], [1002, good, ask(4, GET, '/Users/Me')], [1002, ask(0, GET, '/Users/Me')], [1002, Buffer.concat([Buffer.from([pick([4, 5])]), u32(1), Buffer.from([0])])], [1008, Buffer.concat([Buffer.from([5]), u32(4294967295)])], [1008, ...Array.from({ length: 16 }, () => Buffer.concat([Buffer.from([5]), u32(MB)]))]])
    for (const n of [4, 5]) l.got.set(n, { all: [] }); for (const m of said) l.say(m); await until('its end', () => l.over, 3000).catch(() => {}); closed[l.code] = (closed[l.code] ?? 0) + 1; if (l.code !== why) fault(`broken, and ends with ${l.code}, not ${why}`, said.map(m => m.toString('hex').slice(0, 60)).join(' ')); l.close()
  },
  async 'a broken frame'() { broken++; const l = await Line.open(guest), good = ask(1, GET, '/Users/Me'), [why, bytes] = pick([[1002, frame(good, 2, { mask: false })], [1003, frame(good, 1)], [1003, frame(good, 2, { fin: false })], [1003, frame(good, 0)], [1002, frame(good, pick([3, 7, 11, 15]))], [0, randomBytes(1 + below(300))]]); l.s.write(bytes); await until('its end', () => l.over, why ? 3000 : 300).catch(() => {}); if (why && !l.over) fault(`a broken frame ends nothing (${why})`, bytes.toString('hex').slice(0, 80)); l.close() },
  // Bytes changed at random. Whatever comes of it, nobody else notices.
  async noise() { broken++; const l = await Line.open(pick([admin, guest])); for (let i = 1 + below(6); i-- && !l.over;) { const m = Buffer.from(ask(i * 7 + 1, pick([GET, POST, DELETE]), path(pick(talks)[1], guest).slice(0, 300), pick(['', '{}', '{"Played":true}']))); for (let k = below(4); k--;) m[below(m.length)] = below(256); l.got = { get: () => ({ all: [], begun: true }), size: 0, set() {}, delete() {} }; l.message = () => {}; l.say(m) } await sleep(20); l.close() },
  async 'an odd path'() { const l = await line(guest), q = pick(['Users/Me', '', '*', 'http://elsewhere/Users/Me', '/Users/Me HTTP/1.1\r\nAuthorization: MediaBrowser Token="x"\r\nX: ', '/Users/Me\n', '/Users/Me\0', '/\u00dcsers/Me', `/Users/Me?ApiKey=${admin.token}`, `/Users/Me?a=1&aPiKeY=${admin.token}`, `/Users/Me?%41piKey=${admin.token}`, '/Users/Me?ticket=t0', `/Items?x=${'a'.repeat(9000)}`]), r = await l.call(GET, q); if (r.status !== 400) fault(`an odd path is answered with ${r.status}: ${JSON.stringify(q.slice(0, 80))}`, r.body.slice(0, 200)) },
}
const often = ['question', 'question', 'question', 'question', 'question', 'question', 'change', 'many at once'], counts = {}
for (const end = Date.now() + seconds * 1000; Date.now() < end && faults < 15;) {
  const what = below(3) ? pick(often) : pick(Object.keys(STEPS)); counts[what] = (counts[what] ?? 0) + 1; const was = faults; try { await STEPS[what]() } catch (e) { fault(`${what}: ${e.message}`, e.stack?.split('\n')[1]); for (const l of lines.values()) l.close(); lines.clear(); await sleep(300) } // sleep: the server takes note that they are over
  if (!server.running) { fault('the server ended', server.log.slice(-600)); break } if (faults > was) await admin.post(`/Users/${guestId}/Policy`, Policy)
}
const me = await by(admin, GET, '/Users/Me'); if (me.status !== 200) fault(`afterwards: ${me.status}`)
console.log(`talk: seed ${seed}, ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}; ${asked} questions compared (${Object.entries(statuses).map(([k, v]) => `${v} x ${k}`).join(', ')}), ${changes} changes, ${bars} times barred, ${parts} parts, ${broken} broken (${Object.entries(closed).map(([k, v]) => `${v} x ${k}`).join(', ')}), ${faults} faults`)
for (const l of lines.values()) l.close(); await server.close(); rmSync(library, { recursive: true, force: true }); process.exit(faults ? 1 : 0)
