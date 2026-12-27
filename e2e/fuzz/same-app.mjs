// Whether two builds of our Linux app ask a server the same, down to the names, order and values of the heads. For what
// must change nothing, such as a new protocol that is off. same.mjs does it for the server's answers.
//   e2e/run.sh same-app OLD [NEW] [--rounds N] [--verbose]
// OLD and NEW are peebee-native, and NEW is build/peebee-native if it isn't given. Both do the same evening at the same
// server, N times in turns, each time as somebody new: signing in, a library, a film with jumps and a pause, one with
// subtitles, a show's page, searching, closing and coming back, the settings with users and plugins, and signing out.
// What depends on the moment is made alike first: IDs that are new each time, times, places in a film, and how often
// something is asked, and how far a word is typed when the app first searches. A question that one of them asks and the other never does is a difference. So is any socket.
// Needs build/peebee-film (clients/film/build.sh).
import { copyFileSync, existsSync, mkdtempSync, rmSync, cpSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
Object.assign(process.env, { CLIENT: 'native', TARGET: 'peebee' })
// The app marks and changes things, so it gets a library of its own, as in same.mjs.
const library = mkdtempSync(join(tmpdir(), 'same-app-library-')); cpSync(process.env.MEDIA ?? '', library, { recursive: true }); process.env.MEDIA = library
const { PASS, readyServer, sleep } = await import('../lib.mjs'), { Person } = await import('../clients.mjs')

const args = process.argv.slice(2).filter(a => a !== '--verbose'), verbose = process.argv.includes('--verbose'), at = args.indexOf('--rounds'), rounds = at < 0 ? 2 : +args.splice(at, 2)[1], build = join(import.meta.dirname, '../../build'), from = process.env.FROM ?? '.'
const programs = [args[0], args[1] ?? join(build, 'peebee-native')].map(p => p && resolve(from, p))
for (const p of [...programs, join(build, 'peebee-film')]) if (!p || !existsSync(p)) { console.error('say which programs: e2e/run.sh same-app OLD [NEW], and build peebee-film'); process.exit(2) }
// The helper has to lie beside the app.
const copies = programs.map((p, i) => { const c = join(build, `same-app-${process.pid}-${i}`); copyFileSync(p, c); return c })

const { server, admin } = await readyServer(), known = new Set([admin.userId])
for (const p of ['/Items?recursive=true&fields=MediaSources', '/UserViews', '/Library/VirtualFolders']) for (const [id] of ((await admin.get(p)).text ?? '').matchAll(/\b[0-9a-f]{32}\b/g)) known.add(id)

/// What was asked, made alike, and in which step it was asked first.
let asked, step
const calm = t => t.replace(/\bevening-\d+\b/g, '(name)').replace(/\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\b/g, id => known.has(id.replaceAll('-', '')) ? id : '(an ID)')
  .replace(/20\d\d-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?Z?/g, '(now)').replace(/bytes=\d+-\d*/g, 'bytes=(a place)').replace(/((?:Ticks|Position|SeekTo)"?[:=])-?\d+/gi, '$1(a place)').replace(/127\.0\.0\.1:\d+/g, '(here)').replace(/searchTerm=\w+/g, 'searchTerm=(so far)')
const write = (q, body) => {
  const heads = []; for (let i = 0; i < q.rawHeaders.length; i += 2) heads.push(`${q.rawHeaders[i]}: ${/^content-length$/i.test(q.rawHeaders[i]) ? '(so many)' : q.rawHeaders[i + 1]}`)
  const line = calm(`${q.method} ${q.url} | ${heads.join(' | ')}${body.length ? ` | ${body.toString('utf8')}` : ''}`); if (!asked.has(line)) asked.set(line, step)
}
const line = createServer(async (q, r) => {
  const body = Buffer.concat(await q.toArray().catch(() => [])); write(q, body)
  const u = new URL(server.url), up = request({ hostname: u.hostname, port: u.port, method: q.method, path: q.url, headers: q.headers, agent: false }, a => { r.writeHead(a.statusCode, a.rawHeaders); a.pipe(r) })
  up.on('error', () => r.destroy()); r.on('close', () => up.destroy()); up.end(body)
})
line.on('upgrade', (q, s) => { write(q, Buffer.from('(a socket)')); s.destroy() })
await new Promise(r => line.listen(0, '127.0.0.1', r))

let people = 0
async function evening(program) {
  process.env.PEEBEE_NATIVE = program; asked = new Map(); const name = `evening-${++people}`
  const { Id } = await admin.post('/Users/New', { Name: name, Password: PASS }).then(r => r.json ?? r); const policy = (await admin.get(`/Users/${Id}`)).json?.Policy
  if (policy) await admin.post(`/Users/${Id}/Policy`, { ...policy, IsAdministrator: true })
  const person = new Person(`http://127.0.0.1:${line.address().port}`), on = what => { step = what }
  try {
    on('signing in'); let app = await person.open(); await app.fill('Name', name); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Movies', { role: 'button' }); await sleep(1500) // sleep: posters
    on('a library'); await app.click('Movies', 'button'); await app.see('Movies', { role: 'heading' }); await app.see('Long Drift', { role: 'button' }); await sleep(1500) // sleep: posters
    on('a film'); await app.click('Long Drift', 'button'); await app.see('Play', { role: 'button' }); await sleep(1000); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await sleep(2000) // sleep: it plays
    on('jumping'); for (const k of ['right', 'right', 'left']) { await app.key(k); await sleep(700) }
    const bar = await app.find('Position'); await app.clickAt(bar.x + bar.w * .6, bar.y + bar.h / 2); await sleep(2000)
    on('a pause'); await app.key('space'); await sleep(700); await app.key('space'); await sleep(11000) // sleep: until the next word to the server
    on('leaving a film'); await app.click('Back', 'button'); await app.see('Long Drift', { role: 'heading' }); await sleep(1000); await app.click('Back', 'button'); await app.see('Movies', { role: 'heading' })
    on('subtitles'); await app.click('Deep Trench', 'button'); await app.see('Play', { role: 'button' }); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await sleep(1000); await app.click('Subtitles', 'button'); await sleep(1500)
    await app.click('Back', 'button'); await app.see('Deep Trench', { role: 'heading' }); await app.click('Back', 'button'); await app.see('Movies', { role: 'heading' }); await app.click('Back', 'button')
    on('a show'); await app.see('Home', { role: 'heading' }); await app.click('Shows', 'button'); await app.see('Shows', { role: 'heading' }); await app.click('Fin Tales', 'button'); await app.see('Fin Tales', { role: 'heading' }); await sleep(1500)
    await app.click('Back', 'button'); await app.see('Shows', { role: 'heading' }); await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
    on('searching'); const box = await app.find('Search', 'textbox'); if (box) { await app.fill('Search', 'reef'); await sleep(1500) }
    on('coming back'); app = await person.reopen(); await app.see('Movies', { role: 'button' }); await sleep(2000) // sleep: posters
    on('the settings'); await app.click('Settings', 'button'); await sleep(1000)
    for (const page of ['Users', 'Plugins']) if (await app.find(page, 'button')) { await app.click(page, 'button'); await sleep(1500); await app.click('Back', 'button'); await sleep(700) } // sleep: what the page asks
    const out = await app.find('Sign out', 'button')
    on('signing out'); if (out) { await app.click('Sign out', 'button'); await sleep(1500) }
  } finally { await person.leave() }
  return asked
}
let differ = 0
try {
  const all = [new Map(), new Map()], each = [[], []]
  for (let n = 0; n < rounds; n++) for (const i of [0, 1]) { const a = await evening(copies[i]); each[i].push(a); for (const [q, s] of a) if (!all[i].has(q)) all[i].set(q, s) }
  for (const [i, who] of [[0, 'only the old one asks'], [1, 'only the new one asks']]) for (const [q, s] of all[i]) if (!all[1 - i].has(q)) { differ++; console.log(`✖ ${who}, at "${s}", in ${each[i].filter(a => a.has(q)).length} of ${rounds} rounds\n    ${q.slice(0, 900)}`) }
  if (verbose) for (const [q, s] of all[0]) console.log(`${s}: ${q.slice(0, 160)}`)
  console.log(`same-app: ${rounds} evenings each, ${all[0].size} and ${all[1].size} different questions, ${differ} differ`)
} finally { line.close(); line.closeAllConnections(); await server.stop(); for (const f of [library, ...copies]) rmSync(f, { recursive: true, force: true }) }
process.exit(differ ? 1 : 0)
