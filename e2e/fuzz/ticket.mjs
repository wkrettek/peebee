// The ticket that opens a socket of our own protocol (PROTO-3, PROTO-4), against a model that knows after each step what a
// ticket is worth and who may be connected. Three people with several sign-ins each ask for tickets and show them:
// rightly, twice, twenty times at once, at other addresses, with somebody else's sign-in beside them, without the word.
// They sign out, get new passwords, are barred and deleted, and the switch goes off and on.
//   e2e/run.sh ticket [--for SECONDS] [--seed N]
import { randomBytes } from 'node:crypto'
import { request } from 'node:http'
process.env.TARGET = 'peebee'
const { Api, NOWHERE, deviceHeader, finishSetup, sleep, until } = await import('../lib.mjs'), { Server } = await import('../server.mjs')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60); let state = seed
const below = n => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n) }, pick = a => a[below(a.length)]
const server = await Server.fresh(); await finishSetup(server.url); const admin = await new Api(server.url).as('the-admin')
let on = false, tickets = [], sockets = [], signins = [], faults = 0, steps = 0, opened = 0, refused = 0, made = 0; const people = [], did = [], counts = {}
const fault = what => { faults++; console.log(`✖ step ${steps}: ${what}\n    after ${did.slice(-10).join(', ')}`) }

/// Asks for a socket. Says what it speaks, or the status of the refusal.
const open = (query, { word = 'peebee.1', headers = {}, path = '/socket' } = {}) => new Promise((yes, no) => {
  const r = request(`${server.url}${path}${query}`, { agent: false, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': 13, 'sec-websocket-key': randomBytes(16).toString('base64'), ...word && { 'sec-websocket-protocol': word }, ...headers } })
  r.on('response', a => { a.resume(); yes({ status: a.statusCode }) }); r.on('error', no); r.end()
  r.on('upgrade', (a, line, first) => { const me = { status: 101, ours: a.headers['sec-websocket-protocol'] === 'peebee.1', heard: Buffer.from(first), over: false, line, since: Date.now() }; line.on('data', d => { me.heard = Buffer.concat([me.heard, d]) }); line.on('error', () => {}); for (const e of ['close', 'end']) line.on(e, () => { me.over = true }); yes(me) })
})
const person = async n => { const name = `p${n}-${randomBytes(3).toString('hex')}`, { json } = await admin.post('/Users/New', { Name: name, Password: 'Reef-Pass' }); return { n, id: json.Id, name, pass: 'Reef-Pass', barred: false } }
for (let n = 0; n < 3; n++) people.push(await person(n))
const signIn = async p => { const s = { p, api: await new Api(server.url).as(`d${below(1e9)}`, p.name, p.pass), over: false }; signins.push(s); return s }
/// The old way is the judge of who is still signed in.
const judge = async () => { for (const s of signins) if (!s.over && (await s.api.get('/Users/Me')).status === 401) { s.over = true; tickets = tickets.filter(t => t.s !== s) } signins = signins.filter(s => !s.over || sockets.some(x => x.s === s)) }
/// Every socket is open or over as it has to be. One of Jellyfin's says when a person's sockets end, and ours do the same.
const settled = async () => {
  await until('', () => sockets.every(x => x.over === (x.s.over || x.ours && !on)), 2000).catch(() => { for (const x of sockets) if (x.over !== (x.s.over || x.ours && !on)) fault(`a socket of ${x.ours ? 'ours' : "Jellyfin's"} is ${x.over ? 'over' : 'open'}, and its sign-in is ${x.s.over ? 'over' : 'good'}, the switch ${on ? 'on' : 'off'}`) })
  for (const x of sockets) if (x.ours && x.heard.includes('MessageType')) fault("one of ours heard Jellyfin's words")
  // Whoever says nothing for a minute is cut off, which is another matter.
  for (const x of sockets) if (x.over || Date.now() - x.since > 30000) { x.line.destroy(); x.gone = true } sockets = sockets.filter(x => !x.gone)
}
const good = () => signins.filter(s => !s.over && !s.p.barred), keep = (r, s) => { if (r.status === 101) { sockets.push(Object.assign(r, { s })); opened++ } else refused++ }
const wants = (r, want, what) => { if (r.status !== want && !(want === 401 && r.status === 403)) fault(`${what}: ${r.status}, not ${want}`); if (r.status === 101 && !r.ours && want === 101) fault(`${what}: not ours`) }
const STEPS = {
  async 'sign in'() { if (good().length < 7) await signIn(pick(people.filter(p => !p.barred).length ? people.filter(p => !p.barred) : [people[0]])).catch(() => {}) },
  async ticket() {
    const s = pick(good()); if (!s) return; const r = await s.api.post('/Peebee/Ticket'); if (!on) { if (r.status !== 404) fault(`a ticket while it is off: ${r.status}`); return }
    if (r.status !== 200) return fault(`no ticket: ${r.status}`); made++; if (tickets.some(t => t.word === r.json.Ticket)) fault('the same ticket twice')
    tickets.push({ word: r.json.Ticket, s, at: Date.now() }); const mine = tickets.filter(t => t.s === s); if (mine.length > 4) tickets.splice(tickets.indexOf(mine[0]), 1), spent.push(mine[0].word)
  },
  async show() { const t = pick(tickets); if (!t) return; tickets.splice(tickets.indexOf(t), 1); spent.push(t.word); const r = await open(`?ticket=${t.word}`, { word: pick(['peebee.1', 'x, peebee.1', 'peebee.1,y']) }); wants(r, on && !t.s.p.barred && !t.s.over ? 101 : 401, 'a good ticket'); keep(r, t.s) },
  async 'show it to twenty'() { const t = pick(tickets); if (!t) return; tickets.splice(tickets.indexOf(t), 1); spent.push(t.word); const all = await Promise.all(Array.from({ length: 20 }, () => open(`?ticket=${t.word}`))), n = all.filter(r => r.status === 101).length; if (n !== (t.s.p.barred ? 0 : 1)) fault(`twenty at once: ${n} got in`); for (const r of all) keep(r, t.s) },
  async 'show a spent one'() { const w = pick(spent); if (!w) return; const r = await open(`?ticket=${w}`); wants(r, 401, 'a spent ticket'); keep(r, {}) },
  async 'show a made-up one'() {
    const s = pick(good()), h = pick([{}, s ? { authorization: deviceHeader('x', s.api.token) } : {}]), q = pick([`?ticket=t${randomBytes(16).toString('hex')}`, '?ticket=', '?ticket=t', `?ticket=${NOWHERE}`, `?Ticket=t${'0'.repeat(32)}`, s ? `?ticket=${s.api.token}` : '?ticket=x', s ? `?ticket=x&ApiKey=${s.api.token}` : '?ticket=x', '?ticket=%00', `?ticket=${'a'.repeat(5000)}`]); const r = await open(q, { headers: h }), beside = s && (h.authorization || q.includes('ApiKey'))
    // Off, a ticket is only an unknown word in the address, as in 0.1.0, and the sign-in beside it counts.
    if (!on && beside) { if (r.status !== 101 || r.ours) fault(`off, a good sign-in beside a made-up ticket: ${r.status}`); return keep(r, s) }
    wants(r, 401, `made up (${q.slice(0, 40)}${h.authorization ? ', a good sign-in beside it' : ''})`); keep(r, {})
  },
  // The ticket says who it is, and nobody else beside it.
  async 'show it beside another'() { const t = pick(tickets), o = pick(good()); if (!t || !o) return; tickets.splice(tickets.indexOf(t), 1); spent.push(t.word); const r = await open(`?ticket=${t.word}${pick(['', `&ApiKey=${o.api.token}`])}`, { headers: { authorization: deviceHeader('x', o.api.token) } }); wants(r, t.s.p.barred ? 401 : 101, 'beside another sign-in'); keep(r, t.s) },
  async 'show it elsewhere'() { const t = pick(tickets); if (!t) return; const path = pick(['/Users/Me', '/UserViews', '/Items', '/System/Info', '/Peebee/Ticket', '/Sessions']), r = await fetch(`${server.url}${path}?ticket=${t.word}`, { method: path.endsWith('Ticket') ? 'POST' : 'GET' }); if (r.status !== 401) fault(`${path} by ticket: ${r.status}`) },
  async 'show it without the word'() { const t = pick(tickets); if (!t) return; const r = await open(`?ticket=${t.word}`, { word: pick(['', 'peebee.2', 'PEEBEE.1', 'peebee.11', 'peebee']) }); wants(r, 401, "a ticket for Jellyfin's socket"); keep(r, {}) },
  async 'by header'() { const s = pick(good()); if (!s) return; const r = await open('', { headers: { authorization: deviceHeader('x', s.api.token) } }); if (r.status !== 101 || r.ours !== on) fault(`by header: ${r.status}, ours: ${r.ours}`); keep(r, s) },
  async "Jellyfin's"() { const s = pick(good()); if (!s) return; const r = await open(`?ApiKey=${s.api.token}`, { word: '' }); if (r.status !== 101 || r.ours) fault(`Jellyfin's socket: ${r.status}`); keep(r, s) },
  async 'sign out'() { const s = pick(good()); if (s) await s.api.post('/Sessions/Logout') },
  async 'a new password'() { const p = pick(people), pass = `Reef-${below(1e6)}`; await admin.post(`/Users/Password?userId=${p.id}`, { NewPw: pass }); p.pass = pass },
  async 'bar somebody, or not any more'() { const p = pick(people), { json } = await admin.get(`/Users/${p.id}`); await admin.post(`/Users/${p.id}/Policy`, { ...json.Policy, IsDisabled: !p.barred }); p.barred = !p.barred },
  async 'delete somebody'() { const n = below(3), p = people[n]; await admin.call('DELETE', `/Users/${p.id}`); people[n] = await person(n) },
  async switch() { on = !on; await admin.post('/Peebee/Protocol', { On: on }); if (!on) { spent.push(...tickets.map(t => t.word)); tickets = [] } },
  async nonsense() { const x = pick(sockets.filter(x => x.ours && !x.over)); if (!x) return; const mask = randomBytes(4), data = randomBytes(below(2000)), head = Buffer.from([0x80 | pick([0, 1, 2, 2, 9, 10]), 0x80 | 126, data.length >> 8, data.length & 255]); if (data.length > 125) x.line.write(Buffer.concat([head, mask, Buffer.from(data.map((b, i) => b ^ mask[i & 3]))])); x.since = 0 },
}
const spent = [], often = ['ticket', 'ticket', 'ticket', 'ticket', 'show', 'show', 'show', 'sign in', 'sign in'], rare = ['switch', 'delete somebody', 'a new password', 'bar somebody, or not any more']
await admin.post('/Peebee/Protocol', { On: on = true }); for (const p of people) await signIn(p)
for (const until_ = Date.now() + seconds * 1000; Date.now() < until_ && faults < 12; steps++) {
  const names = Object.keys(STEPS).filter(n => !rare.includes(n)), what = below(14) === 0 ? pick(rare) : pick([...names, ...often]); if (!on && below(3) === 0) await STEPS.switch()
  // One near its end could go either way.
  for (const t of tickets) if (Date.now() - t.at > 28000) t.old = true; tickets = tickets.filter(t => !t.old)
  did.push(what); counts[what] = (counts[what] ?? 0) + 1; try { await STEPS[what]() } catch (e) { fault(`${what}: ${e.stack?.split('\n').slice(0, 2).join(' ')}`) }
  if (rare.includes(what) || what === 'sign out') await judge(); await settled(); if (!server.running) { fault('the server ended'); break }
}
// Four of one sign-in, half a minute old.
if (process.argv.includes('--late')) { await admin.post('/Peebee/Protocol', { On: on = true }); const p = await person(9), s = await signIn(p), late = []; for (let i = 0; i < 3; i++) late.push((await s.api.post('/Peebee/Ticket')).json.Ticket); await sleep(29000); wants(await open(`?ticket=${late[0]}`), 101, 'after 29 s'); await sleep(1500); wants(await open(`?ticket=${late[1]}`), 401, 'after 30.5 s') }
console.log(`ticket: seed ${seed}, ${steps} steps, ${made} tickets, ${opened} sockets opened, ${refused} refused, ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}, ${faults} faults`)
for (const x of sockets) x.line.destroy(); await server.close(); process.exit(faults ? 1 : 0)
