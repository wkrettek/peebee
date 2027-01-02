// A door between a player and the server, for finding out what a player does on a bad line. All that isn't film passes
// untouched. It also writes down each question for film and what went out, which the player can't talk its way out of.
//
//   const door = await openDoor(server.url)     or a film's path: then no server is needed, and any address gives the film
//   door.url                                    where the player goes instead
//   door.next({ after: 100000, cut: true })     what happens to the next answer with film, in the order of the calls:
//     late: ms          before anything comes
//     rate: bytes       a second, at most
//     after: bytes      then what follows here happens, or it does at once:
//     cut: true         the connection ends in the middle
//     hang: ms          nothing comes for so long, and the connection stays. Infinity is for ever
//     refuse: 503       this answer, and no film
//   door.always({ rate: 1e6 })                  the same for every answer that `next` says nothing about
//   door.shut(); door.open()                    the server is gone, with every connection, and back at the same address
//   door.log                                    { n, method, path, range, status, from, given, ended } of each. `given` is what was handed to
//                                               the system for sending, and `ended` is whole, cut or left
//   door.told                                   { path, body } of what the server hears about playing
//   door.lists                                  { path, packed } of each list of a converted film's pieces, and how it may be compressed
//   await door.close()
//
// As a program, for players without a test around them: node e2e/door.mjs FILM-OR-URL [--seed N] [--port N]
// With a seed, half of the answers go wrong at random. The same seed gives the same line, as long as the player asks the same.
import { createServer, request } from 'node:http'
import { request as secure } from 'node:https'
import { createReadStream, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Not pictures, lists or subtitles.
const FILM = /^\/(videos\/[^/]+\/(stream|hls1\/)|items\/[^/]+\/(file|download)|peebee\/videos\/[^/]+\/stream)/i
const PIECE = 16384

/// What goes wrong at random, from numbers between 0 and 1.
export const trouble = next => () => {
  if (next() < 0.5) return {}
  const after = Math.floor(2 ** (next() * 22)), kind = Math.floor(next() * 5)
  return [{ after, cut: true }, { after, hang: Math.floor(next() * 3000) }, { late: Math.floor(next() * 1500) }, { rate: Math.floor(2 ** (17 + next() * 6)) }, { refuse: 503 }][kind]
}

/// The film as a server would send it, read anew for each question.
const film = path => createServer((q, r) => {
  let s; try { s = statSync(path) } catch { r.writeHead(404); return r.end() }
  const stamp = s.mtime.toUTCString(), head = { 'Accept-Ranges': 'bytes', 'Content-Type': 'application/octet-stream', 'Last-Modified': stamp }
  const range = (q.headers['if-range'] ?? stamp) === stamp && q.headers.range?.match(/^bytes=(\d*)-(\d*)$/)
  let [from, to] = [0, s.size - 1]
  if (range && (range[1] || range[2])) {
    if (range[1]) { from = +range[1]; if (range[2]) to = Math.min(to, +range[2]) } else from = Math.max(0, s.size - +range[2])
    if (from >= s.size || from > to) { r.writeHead(416, { ...head, 'Content-Range': `bytes */${s.size}`, 'Content-Length': 0 }); return r.end() }
    head['Content-Range'] = `bytes ${from}-${to}/${s.size}`
  }
  r.writeHead(head['Content-Range'] ? 206 : 200, { ...head, 'Content-Length': to - from + 1 })
  if (q.method === 'HEAD' || to < from) return r.end()
  const f = createReadStream(path, { start: from, end: to }); f.on('error', () => r.destroy()); r.on('close', () => f.destroy()); f.pipe(r)
})
const listen = (s, port) => new Promise((ok, no) => { s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s.address().port)) })

export async function openDoor(target, { port = 0 } = {}) {
  const own = /^https?:/.test(target) ? null : film(target), to = new URL(own ? `http://127.0.0.1:${await listen(own, 0)}` : target)
  const lines = new Set(), log = [], told = [], planned = []; let usual = () => ({}), shut = false, lag = null
  const door = { log, told, lists: [], next: how => { planned.push(how) }, always: how => { usual = typeof how === 'function' ? how : () => how } }
  /// Everything else at an address like `what` comes `ms` later, or then only the status `refuse`.
  door.lag = (what, ms, refuse) => { lag = what && { what, ms, refuse } }
  const ask = (q, done) => (to.protocol === 'https:' ? secure : request)({ hostname: to.hostname, port: to.port, method: q.method, path: q.url, headers: { ...q.headers, host: to.host }, agent: false }, done)
  const wait = (r, ms) => new Promise(ok => { const done = () => { clearTimeout(t); r.off('close', done); ok() }, t = ms === Infinity ? null : setTimeout(done, ms); r.on('close', done) })

  async function pass(q, r) {
    if (door.playback?.(q, r)) return
    const path = q.url.split('?')[0], isFilm = own || FILM.test(path), how = isFilm ? planned.shift() ?? usual() : {}
    // Without what follows the `?`, because a token can be in there.
    const line = { n: log.length, t: performance.now(), method: q.method, path, rate: +(/[?&]VideoBitrate=(\d+)/.exec(q.url)?.[1] ?? 0), joined: /&Joined=1/.test(q.url), range: q.headers.range, status: 0, from: 0, given: 0, ended: 'left' }
    if (isFilm) log.push(line)
    else if (/\.m3u8$/.test(path)) door.lists.push({ path, packed: q.headers['accept-encoding'] ?? '' })
    else if (/^\/sessions\/playing/i.test(path)) { const t = { path, body: '' }; told.push(t); q.on('data', d => { t.body += d }) }
    if (how.late) await wait(r, how.late)
    if (!isFilm && lag?.what.test(path)) { how.refuse = lag.refuse; await wait(r, lag.ms) }
    if (r.destroyed) return
    if (how.refuse) { line.status = how.refuse; line.ended = 'whole'; q.resume(); r.writeHead(how.refuse, { 'Content-Length': 0 }); return r.end() }
    const up = ask(q, async back => {
      line.status = back.statusCode; line.from = +(back.headers['content-range']?.match(/ (\d+)-/)?.[1] ?? 0)
      r.writeHead(back.statusCode, back.statusMessage, back.rawHeaders)
      if (!isFilm) { back.pipe(r); back.on('error', () => r.destroy()); return }
      r.flushHeaders()
      const stop = how.cut || how.hang ? how.after ?? 0 : Infinity, begun = performance.now(); let hung = false
      const fault = async () => {
        // What was given still goes out, so that `given` is true.
        if (how.cut) { line.ended = 'cut'; await new Promise(ok => { r.once('close', ok); r.socket.end() }); return }
        hung = true; await wait(r, how.hang)
      }
      try {
        if (stop === 0) await fault()
        for await (const all of back) for (let at = 0; at < all.length && !r.destroyed;) {
          const n = Math.min(PIECE, all.length - at, hung ? Infinity : stop - line.given)
          const ready = r.write(all.subarray(at, at + n)); at += n; line.given += n
          if (!ready) await new Promise(ok => { const go = () => { r.off('drain', go); r.off('close', go); ok() }; r.on('drain', go); r.on('close', go) })
          if (how.rate) { const early = line.given / how.rate * 1000 - (performance.now() - begun); if (early > 1) await wait(r, early) }
          if (!hung && line.given >= stop && !r.destroyed) await fault()
        }
        if (!r.destroyed) { line.ended = 'whole'; r.end() }
      } catch { r.destroy() }
      back.destroy()
    })
    up.on('error', () => { if (!r.headersSent && !r.destroyed) { line.status = 502; r.writeHead(502, { 'Content-Length': 0 }); r.end() } else r.destroy() })
    r.on('close', () => up.destroy()); q.pipe(up)
  }
  const make = () => {
    const s = createServer({ keepAliveTimeout: 0 }, pass)
    s.on('connection', c => { lines.add(c); c.on('error', () => {}); c.on('close', () => lines.delete(c)) })
    // A WebSocket only goes through.
    s.on('upgrade', (q, a, first) => {
      const up = ask(q, back => { a.end(`HTTP/1.1 ${back.statusCode} ${back.statusMessage}\r\nConnection: close\r\n\r\n`); back.resume() })
      up.on('upgrade', (back, b, rest) => {
        a.write(`HTTP/1.1 101 Switching Protocols\r\n${back.rawHeaders.reduce((t, h, i) => t + h + (i % 2 ? '\r\n' : ': '), '')}\r\n`)
        b.on('error', () => a.destroy()); a.on('close', () => b.destroy()); b.on('close', () => a.destroy()); a.write(rest); b.write(first); a.pipe(b); b.pipe(a)
      })
      up.on('error', () => a.destroy()); up.end()
    })
    return s
  }
  const end = s => new Promise(ok => { s.close(ok); for (const c of lines) c.destroy() })
  let server = make(); const at = await listen(server, port); door.url = `http://127.0.0.1:${at}`
  door.shut = async () => { if (!shut) { shut = true; await end(server) } }
  door.open = async () => { if (shut) { server = make(); await listen(server, at); shut = false } }
  door.close = async () => { await door.shut(); if (own) await new Promise(ok => { own.close(ok); own.closeAllConnections() }) }
  return door
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), take = name => { const i = args.indexOf(name); return i < 0 ? undefined : +args.splice(i, 2)[1] }, seed = take('--seed'), port = take('--port')
  if (args.length !== 1) { console.error('node e2e/door.mjs FILM-OR-URL [--seed N] [--port N]'); process.exit(2) }
  const door = await openDoor(args[0], { port })
  let n = seed; if (seed !== undefined) door.always(trouble(() => { n = n + 0x6d2b79f5 | 0; let t = Math.imul(n ^ n >>> 15, 1 | n); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }))
  console.log(door.url)
  process.on('SIGINT', () => { for (const l of door.log) console.log(JSON.stringify(l)); process.exit() })
}
