// The server goes away and comes back while somebody looks around in our own Linux app (#286). Whoever opened a page in the
// meantime gets it without touching anything, nothing that was changed is sent twice, the app doesn't storm a server
// that is away, and nobody else at the same address hears who is signed in.
//   e2e/run.sh back [--for SECONDS] [--seed N] [--no-502] [--marks]
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
Object.assign(process.env, { CLIENT: 'native', TARGET: 'peebee' })
// Films are marked here, so the library is a copy.
const library = mkdtempSync(join(tmpdir(), 'back-library-')); cpSync(process.env.MEDIA ?? '', library, { recursive: true }); process.env.MEDIA = library
const { PASS, USER, readyServer, sleep, until } = await import('../lib.mjs'), { Person } = await import('../clients.mjs')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60); let state = seed
const below = n => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n) }, pick = a => a[below(a.length)]
const { server, admin } = await readyServer(), film = (await admin.movie('Red Tide')).Id

/// How the server is, what it was asked, and who else may answer at its address.
let how = 'well', log = [], sockets = new Set(); const silent = new Set()
const line = createServer((q, r) => {
  log.push({ when: Date.now(), how, method: q.method, path: q.url.split('?')[0], token: /Token="[0-9a-f]/.test(q.headers.authorization ?? '') || /api_?key=/i.test(q.url) })
  if (how === 'gone') return q.socket.destroy()
  if (how === 'silent' || how === 'quiet') { silent.add(r); return }
  if (how === '502') { q.resume(); r.writeHead(502, { 'content-type': 'text/html' }); return r.end('<html>502</html>') }
  // It doesn't know the person, as another Jellyfin wouldn't.
  if (how === 'another') { q.resume(); if (!/^\/System\/Info\/Public/i.test(q.url)) { r.writeHead(401); return r.end() } r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ Id: 'f'.repeat(32), ServerName: 'Another', Version: '10.11.0', ProductName: 'Jellyfin Server', StartupWizardCompleted: true })) }
  const u = new URL(server.url), up = request({ hostname: u.hostname, port: u.port, method: q.method, path: q.url, headers: q.headers, agent: false }, a => { r.writeHead(a.statusCode, a.headers); a.pipe(r) }); up.on('error', () => r.destroy()); r.on('close', () => up.destroy()); q.pipe(up)
})
/// Our own protocol (TALK=1) goes through as it is, and what the app asks there is written down like the rest. "quiet" is a server that
/// stands still for a while: nothing comes or goes, no connection ends, and afterwards all that was said arrives after all.
let talks = 0; const held = []
const pass = f => { if (how === 'quiet') held.push(f); else f() }
line.on('upgrade', (q, a, first) => {
  log.push({ when: Date.now(), how, method: 'GET', path: q.url.split('?')[0], token: /Token="[0-9a-f]/.test(q.headers.authorization ?? '') }); a.on('error', () => {})
  if (how === 'gone') return a.destroy(); if (how === 'silent' || how === 'quiet') return
  if (how === '502' || how === 'another') return a.end(`HTTP/1.1 ${how === '502' ? 502 : 401} No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
  const u = new URL(server.url), b = connect(+u.port, u.hostname); b.on('error', () => a.destroy()); let rest = Buffer.from(first), hello = 0; talks++
  b.write(`${q.method} ${q.url} HTTP/1.1\r\n${q.rawHeaders.reduce((t, v, i) => t + v + (i % 2 ? '\r\n' : ': '), '')}\r\n`)
  b.on('data', d => pass(() => a.destroyed || a.write(d))); b.on('close', () => pass(() => a.destroy())); a.on('close', () => pass(() => b.destroy()))
  a.on('data', d => {
    pass(() => b.destroyed || b.write(d)); rest = Buffer.concat([rest, d])
    for (;;) {
      if (rest.length < 6) return; let n = rest[1] & 127, at = 2; if (n === 126) { if (rest.length < 8) return; n = rest.readUInt16BE(2); at = 4 } else if (n === 127) { if (rest.length < 14) return; n = Number(rest.readBigUInt64BE(2)); at = 10 }
      if (rest.length < at + 4 + n) return; const key = rest.subarray(at, at + 4), m = Buffer.from(rest.subarray(at + 4, at + 4 + n).map((c, i) => c ^ key[i & 3])), op = rest[0] & 15; rest = rest.subarray(at + 4 + n)
      if (op === 2 && m[0] === 2) log.push({ when: Date.now(), how, ours: true, method: ['', 'GET', 'POST', 'DELETE'][m[6]], path: m.subarray(9, 9 + m.readUInt16LE(7)).toString().split('?')[0], token: false })
    }
  })
})
line.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); if (how === 'gone') s.destroy() }); await new Promise(r => line.listen(0, '127.0.0.1', r))
const be = what => { how = what; if (what !== 'well' && what !== 'quiet') for (const s of sockets) s.destroy(); if (what === 'well') { for (const r of silent) r.destroy(); silent.clear(); for (const f of held.splice(0)) f() } }

const person = new Person(`http://127.0.0.1:${line.address().port}`), app = await person.open(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Movies', { role: 'button' })
const quiet = process.env.TALK ? ['quiet', 'quiet'] : []
let rounds = 0, faults = 0, slowest = 0, marks = 0, most = 0; const troubles = {}, did = []
const fault = what => { faults++; console.log(`✖ round ${rounds}: ${what}\n    after ${did.slice(-8).join(', ')}`) }
const wrong = async () => (await app.text()).filter(t => /reach|Try again|went wrong|lost/i.test(t ?? ''))
const home = async () => { for (let i = 0; i < 6 && !await app.find('Home', 'heading'); i++) { if (!await app.find('Back', 'button')) break; await app.click('Back', 'button'); await sleep(250) } }
/// A page, how to get there from Home, and what it shows when all is there.
const PAGES = { Movies: [['Movies'], 'Red Tide', 'button'], Shows: [['Shows'], 'Fin Tales', 'button'], film: [['Movies', 'Red Tide'], 'Play', 'button'], show: [['Shows', 'Fin Tales'], 'Fin Tales S01E02', 'button'], Users: [['Settings', 'Users'], USER, 'button'] }
const until_ = Date.now() + seconds * 1000
/// A mark that is pressed while the server is away: sent once at most, whoever comes back, and the page then says what the server says.
async function mark() {
  await app.click('Movies', 'button'); await sleep(500); await app.click('Red Tide', 'button'); await app.see('Play', { role: 'button' }); await sleep(500)
  const was = (await app.find('Mark watched', 'button')) ? 'Mark watched' : 'Mark unwatched', trouble = pick(['gone', 'silent', '502', ...quiet]), from = log.length; did.push(`${was}: ${trouble}`); troubles[trouble] = (troubles[trouble] ?? 0) + 1; marks++
  be(trouble); await app.click(was, 'button'); await sleep(500 + below(6000)); be('well'); await sleep(9000)
  const sent = log.slice(from).filter(l => /PlayedItems/i.test(l.path)); if (sent.length > 1) fault(`a mark was sent ${sent.length} times: ${sent.map(l => `${l.method} (${l.how})`).join(', ')}`)
  // Whoever wants it done after all presses "Try again", which is asking for it.
  if (await app.find('Try again', 'button')) { await app.click('Try again', 'button'); await until('', async () => !(await wrong()).length, 10000).catch(() => {}) }
  let Played, says; const look = async () => { ({ Played } = await admin.state(film)); says = await app.find('Mark unwatched', 'button') ? true : await app.find('Mark watched', 'button') ? false : undefined; return says === Played }
  await until('', look, 5000).catch(() => fault(`5 s later the page says ${says}, the server ${Played}, sent: ${log.slice(from).filter(l => !/Images/.test(l.path)).map(l => `${l.method} ${l.path.replace(/[0-9a-f]{32}/g, '*')} (${l.how})`).join(', ')}`))
}
for (; Date.now() < until_; rounds++) {
  be('well'); await home(); await app.see('Movies', { role: 'button', ms: 40000 }); await sleep(300)
  if (below(4) === 0 || process.argv.includes('--marks')) { await mark().catch(e => fault(`marking: ${e.message}`)); continue }
  const page = pick(Object.keys(PAGES)), [way, sign, role] = PAGES[page], trouble = pick(process.argv.includes('--no-502') ? ['gone', 'silent', 'another'] : ['gone', 'silent', '502', 'gone', 'another', ...quiet]), early = below(way.length); did.push(`${page}: ${trouble} before step ${early + 1}`); troubles[trouble] = (troubles[trouble] ?? 0) + 1
  for (const step of way.slice(0, early)) { await app.click(step, 'button'); await sleep(600) }
  const from = log.length; be(trouble === 'another' ? 'gone' : trouble); await app.click(way[early], 'button').catch(() => {}); const away = 500 + below(9000)
  // Nobody else gets an address without the first one being gone from it for a moment.
  if (trouble === 'another') { await sleep(1500); be('another') }
  await sleep(away)
  const asked = log.slice(from); most = Math.max(most, asked.length / (away / 1000 + 1))
  if (trouble === 'another') for (const a of asked) if (a.how === 'another' && a.token) { fault(`another server at the address was told who is signed in: ${a.method} ${a.path}`); break }
  if (asked.length > 12 + away / 400) fault(`${asked.length} questions in ${away} ms to a server that is away`)
  const back = Date.now(); be('well')
  // Then the rest of the way goes as always.
  const last = early === way.length - 1, [next, as] = last ? [sign, role] : [way[early + 1], 'button']
  try { await until('the page', async () => !(await wrong()).length && await app.find(next, as), 45000); slowest = Math.max(slowest, Date.now() - back); did.push(`${Date.now() - back} ms`) } catch { fault(`45 s after the server came back there is no "${next}", but ${(await app.text()).filter(Boolean).slice(0, 14).join(' | ')}`); await app.click('Try again', 'button').catch(() => {}); continue }
  if (!last) { for (const step of way.slice(early + 1)) { await app.click(step, 'button'); await sleep(400) } await app.see(sign, { role, ms: 8000 }).catch(async () => fault(`${page} has no "${sign}", but ${(await app.text()).filter(Boolean).slice(0, 14).join(' | ')}`)) }
}
console.log(`back: seed ${seed}, ${rounds} rounds (${Object.entries(troubles).map(([k, v]) => `${k} ${v}`).join(', ')}), ${marks} marks, the page was right at most ${slowest} ms after the server came back, at most ${most.toFixed(1)} questions a second meanwhile,${process.env.TALK ? ` ${talks} sockets of ours, ${log.filter(l => l.ours).length} questions over them,` : ''} ${faults} faults`)
be('well'); await person.leave(); line.close(); line.closeAllConnections(); await server.close(); rmSync(library, { recursive: true, force: true }); process.exit(faults ? 1 : 0)
