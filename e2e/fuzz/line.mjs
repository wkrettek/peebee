// A real app and a real server, with a bad line between them: answers that stop half way, come late or never,
// lie about their length or their place in a film, or are something else altogether.
//   e2e/run.sh line web|native [--for SECONDS] [--seed N] [--only 'half way'] [--film]      (TARGET=jellyfin to use real Jellyfin as its server)
// With --film somebody stays in a converted film with subtitles, and only its pieces, subtitles and pictures are spoilt.
// Somebody presses whatever is on the screen meanwhile. The app has to stay open and show something, and once
// the line is good again, it has to work as if nothing had been.
import http from 'node:http'

const what = process.argv[2] === 'native' ? 'native' : 'web'
process.env.CLIENT = what; process.env.TARGET ||= 'peebee'
const { PASS, USER, readyServer, sleep } = await import('../lib.mjs')
const { Person } = await import('../clients.mjs')

const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60)
let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)]

const { server } = await readyServer()
let bad = 0 // One answer in this many is spoilt, or none.
const did = [], note = s => { did.push(s); if (did.length > 40) did.shift() }
const head = (r, extra = {}) => { const h = { ...r.headers, connection: 'close', ...extra }; for (const k in h) if (h[k] === null) delete h[k]; return `HTTP/1.1 ${r.statusCode} X\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n` }
/// Each gets the browser's connection, the server's answer and its body.
const spoil = {
  'hangs up': (s) => s.destroy(),
  'stops half way': (s, r, b) => { s.write(head(r)); s.write(b.subarray(0, b.length >> 1)); setTimeout(() => s.destroy(), 50) },
  'stops in the head': (s, r) => { s.end(head(r).slice(0, 30)) },
  'says it is longer': (s, r, b) => { s.write(head(r, { 'content-length': b.length + 1000, 'transfer-encoding': null })); s.end(b) },
  'says it is shorter': (s, r, b) => { s.write(head(r, { 'content-length': b.length >> 1, 'transfer-encoding': null })); s.end(b) },
  'waits three seconds': (s, r, b) => { setTimeout(() => { s.write(head(r)); s.end(b) }, 3000) },
  'is a proxy that lost the server': (s) => s.end('HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/html\r\nContent-Length: 20\r\nConnection: close\r\n\r\n<html>502</html>    '),
  'is empty': (s, r) => s.end(head(r, { 'content-length': 0, 'transfer-encoding': null, 'content-encoding': null })),
  'lies about its place': (s, r, b) => { s.write(head(r, { 'content-range': pick(['bytes 0-9/10', 'bytes 0-0/1', 'bytes 5-1/3', 'bytes 0-9/*', 'x', 'bytes 0-99999999999999999999/99999999999999999999', 'bytes 0-1/18446744073709551615']) })); s.end(b) },
  'says it is compressed': (s, r, b) => { s.write(head(r, { 'content-encoding': 'gzip' })); s.end(b) },
  'is noise': (s, r, b) => { const n = Buffer.from(b); for (let i = 0; i < n.length; i += 1 + below(200)) n[i] = below(256); s.write(head(r)); s.end(n) },
  'sends the reader in a circle': (s, r, b, url) => s.end(`HTTP/1.1 302 Found\r\nLocation: ${url}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`),
  'answers in chunks that make no sense': (s, r) => s.end(`${head(r, { 'content-length': null, 'transfer-encoding': 'chunked' })}zz\r\nabc\r\n`),
}
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '', kinds = Object.keys(spoil).filter(k => k.includes(only))
if (!kinds.length) throw Error(`--only takes part of one of: ${Object.keys(spoil).join(', ')}`)
const inFilm = process.argv.includes('--film'), spoils = u => inFilm ? /^\/(Videos|Audio)\/|\/Images\//i.test(u) : !/^\/(web\/|$)/.test(u)
const line = http.createServer((req, res) => {
  const body = []; req.on('data', d => body.push(d)); req.on('error', () => {}); res.on('error', () => {}); req.socket.on('error', () => {})
  req.on('end', () => {
    // The page itself has to come through, or there is no app to try.
    const how = bad && spoils(req.url) && below(bad) === 0 ? pick(kinds) : ''
    const up = http.request({ host: '127.0.0.1', port: server.port, method: req.method, path: req.url, headers: { ...req.headers, connection: 'close' } }, r => {
      r.on('error', () => res.destroy())
      if (!how) { res.writeHead(r.statusCode, r.headers); r.pipe(res); return }
      const all = []; let size = 0; r.on('data', d => { all.push(d); size += d.length; if (size > 8 << 20) r.destroy() })
      r.on('close', () => { note(`${req.method} ${req.url.replace(/ApiKey=\w+/, '').slice(0, 120)} ${how}`); try { spoil[how](req.socket, r, Buffer.concat(all), req.url) } catch { req.socket.destroy() } })
    })
    up.on('error', () => res.destroy()); res.on('close', () => { if (!how) up.destroy() }); up.end(Buffer.concat(body))
  })
})
await new Promise(r => line.listen(0, '127.0.0.1', r))

const url = `http://127.0.0.1:${line.address().port}`, end = Date.now() + seconds * 1000
let rounds = 0, finds = 0, person
const wrong = why => { finds++; console.log(`${why}\n  round ${rounds} of e2e/run.sh line ${what} --seed ${seed}\n${did.map(d => `    ${d}`).join('\n')}`) }
while (Date.now() < end && finds < 5) {
  rounds++; did.length = 0; bad = 0
  person = new Person(url); let app
  try {
    app = await person.open(); app.ctx?.on('page', p => p.close().catch(() => {})) // GitHub's page would lie over the app.
    await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Movies', { role: 'button' })
    bad = pick([2, 4, 10])
    if (inFilm) {
      await app.click('Movies', 'button'); await app.see('Movies', { role: 'heading' }); await app.click('Deep Trench', 'button'); await app.click('Play', 'button'); await sleep(pick([300, 3000]))
      for (let n = 0; n < 12; n++) {
        await app.check(); const all = await app.controls(); if (!all.length) { wrong('nothing on the screen'); break }
        const b = name => all.find(c => c.name === name && c.role === 'button' && !c.disabled), c = b('Try again') ?? b('Play') ?? (below(3) ? null : b('Subtitles'))
        if (c) { note(`press "${c.name}"`); await app.clickAt(c.x + c.w / 2, c.y + c.h / 2) } else { const k = pick(['right', 'left', 'right']); note(`press ${k}`); await app.key(k) }
        await sleep(pick([50, 300, 1500, 3000]))
      }
      bad = 0; note('the line is good again')
      // It goes on by itself, or says what is wrong and lets the person try again.
      let was = await app.position().catch(() => NaN), fine = false; const by = Date.now() + 25000
      while (!fine && Date.now() < by) {
        await sleep(1000); const all = await app.controls(), at = await app.position().catch(() => NaN), b = n => all.some(c => c.name === n && c.role === 'button')
        fine = at > was || b('Try again') || b('Play'); was = at
      }
      if (!fine) wrong(`a film stands still and says nothing, 25 s after the line was good again\n  on the screen: ${(await app.text()).join(' | ').slice(0, 300)}`)
    }
    const until = Date.now() + 25000
    for (let n = 0; !inFilm && n < 25 && Date.now() < until; n++) {
      await app.check()
      const all = await app.controls(); if (!all.length) { wrong('nothing on the screen'); break }
      const some = all.filter(c => c.role === 'button' && !c.disabled && c.name !== 'Sign out' && !/feedback|GitHub/i.test(c.name) && c.x >= 0 && c.y >= 0 && c.x + c.w <= 1280 && c.y + c.h <= 720 && c.w > 0)
      const play = some.find(c => c.name === 'Play' || c.name.startsWith('Resume')), playing = all.some(c => c.name === 'Position')
      const c = play && below(3) ? play : some.length ? pick(some) : null
      if (playing && !below(3)) { const k = pick(['right', 'left', 'space']); note(`press ${k}`); await app.key(k) } else if (c) { note(`press "${c.name}"`); await app.clickAt(c.x + c.w / 2, c.y + c.h / 2) }
      await sleep(pick([50, 300, 1500]))
    }
    bad = 0; note('the line is good again'); await sleep(3500)
    // Home, from wherever this is, and a film that plays.
    for (let n = 0; n < 12 && !(await app.find('Movies', 'button')); n++) {
      await app.check(); const all = await app.controls(), b = all.find(c => ['Back', 'Cancel', 'Close'].includes(c.name) && c.role === 'button'), again = all.find(c => c.name === 'Try again')
      if (all.some(c => c.name === 'Password')) { await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button') } else if (b ?? again) await app.clickAt((b ?? again).x + 5, (b ?? again).y + 5)
      await sleep(700)
    }
    await app.see('Movies', { role: 'button' }); await app.click('Movies', 'button'); await app.see('Movies', { role: 'heading' }); await app.click(inFilm ? 'Deep Trench' : 'Red Tide', 'button'); await app.click((await app.see('Play', { role: 'button' })).name, 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); note('the last film plays')
    const from = await app.position(); await sleep(3000); if (await app.position() <= from) wrong('a film stands still on a good line')
    await app.check()
  } catch (e) { wrong(`${e.message}\n  on the screen: ${(await app?.text().catch(() => []))?.join(' | ').slice(0, 400)}`) } finally { await person.leave() }
}
line.closeAllConnections(); line.close(); await server.close()
console.log(`${rounds} rounds with --seed ${seed}, ${finds} finds`)
process.exit(finds ? 1 : 0)
