// Hard days: what is too slow or too rough for every change. Runs nightly, and with e2e/run.sh wide.
// Only against Peebee: these say how it should hold up, not how Jellyfin does.
import { after, test as runTest, describe } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, appendFileSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createSocket } from 'node:dgram'
import { cpus, homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { failingDisk } from './fuzz/disk.mjs'
import { Api, MEDIA, PASS, USER, addLibrary, finishSetup, readyServer, scan, sleep, until } from './lib.mjs'
import { Server, freePort, lookFor } from './server.mjs'
import { Room, apart, clicks, film as chirps, hum, play } from './ear.mjs'
import { openDoor, trouble } from './door.mjs'
import { Person } from './clients.mjs'
import { film as numbered, truth } from './films.mjs'

const clip = `${MEDIA}/movies/Red Tide (2019)/Red Tide (2019).mp4`
const withServer = async f => { const s = await readyServer(); try { await f(s.admin, s.server) } finally { if (s.server.running) await s.server.close() } }
const ticks = pid => { const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return +f[11] + +f[12] }
const memory = pid => +readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1] / 1024
const ms = async f => { const t = performance.now(); await f(); return performance.now() - t }
// faults.c tells us when a call actually reaches the hanging drive. The
// server collects stderr from startup, even before Refresh has answered.
const blocked = server => (server.log.match(/faults: drive blocked/g) ?? []).length
async function waitForDrive(server, count) {
  const signal = AbortSignal.timeout(5000)
  while (blocked(server) < count) await once(server.proc.stderr, 'data', { signal })
}
// Clear the timer when the request settles so it cannot keep Node alive after the last test.
async function within(ms, request) {
  let timer
  const limit = new Promise(resolve => { timer = setTimeout(() => resolve({ status: `nothing in ${ms} ms` }), ms) })
  try { return await Promise.race([request, limit]) } finally { clearTimeout(timer) }
}
async function stopWithStuckDrive(server, grace) {
  server.proc.kill('SIGTERM')
  await within(grace, server.exited)
  if (server.running) server.proc.kill('SIGKILL')
  await server.exited
}
/// The same "random" numbers for the same seed, so that a failure can be repeated: SEED=123 e2e/run.sh wide HARD-1
const random = seed => () => { seed = seed + 0x6d2b79f5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }

// A timeout on the whole suite cancels every test still waiting to run.
function test(name, options, fn) {
  if (typeof options === 'function') { fn = options; options = {} }
  return runTest(name, { timeout: 600000, ...options }, fn)
}

describe('hard days', { concurrency: false }, () => {
  test('HARD-1 malformed requests', () => withServer(async (api, server) => {
    const seed = +(process.env.SEED ?? Date.now() % 1e9), next = random(seed), below = n => Math.floor(next() * n), pick = a => a[below(a.length)]
    const paths = ['/', '/web/', '/Items', `/Items/${'f'.repeat(32)}`, '/Users/Me', '/Startup/Complete', '/System/Info', '/%00', '/%ff%fe', '/%', '/a/../../etc/passwd', '//', '/Items/-', `/Items/${'-'.repeat(40)}`, '/UserViews', '/Library/VirtualFolders', `/Items/${'9'.repeat(40)}`, `/${'é'.repeat(9)}`, '/Shows/x/Episodes', '/Videos/1/stream.mp4', '/socket', '/DisplayPreferences/x', '/Playback/BitrateTest']
    const queries = ['', '?', '?a', '?=', '?ApiKey=', `?ApiKey=${api.token}`, `?ApiKey=${api.token}&limit=-1&startIndex=9223372036854775807`, `?ApiKey=${api.token}&searchTerm=%ff`, `?ApiKey=${api.token}&ids=,,,`, `?ApiKey=${api.token}&recursive=true&sortBy=,,,&limit=-9223372036854775808`, `?ApiKey=${api.token}&size=-1`, `?${'a=1&'.repeat(300)}`]
    const bodies = ['', '{', '{}', '[]', 'null', '"x"', '{"Username":1,"Pw":[]}', '['.repeat(5000), '{"Username":"\\ud800","Pw":""}', '\0', '1e999']
    const lengths = b => below(12) ? `Content-Length: ${Buffer.byteLength(b)}` : pick(['Content-Length: -1', 'Content-Length: 99999999999999999999', 'Transfer-Encoding: chunked', 'Content-Length: 1\r\nContent-Length: 2', 'Expect: 100-continue'])
    const one = () => new Promise(done => {
      const body = pick(bodies), raw = `${pick(['GET', 'POST', 'DELETE', 'HEAD', 'OPTIONS', 'PUT', 'BREW'])} ${pick(paths)}${pick(queries)} HTTP/1.1\r\nHost: x\r\nAuthorization: ${pick(['', 'MediaBrowser', 'MediaBrowser Token="', 'MediaBrowser =""', `MediaBrowser ${'x="y",'.repeat(200)}`])}\r\nRange: ${pick(['', 'bytes=0-', 'bytes=-', 'bytes=9223372036854775807-', 'bytes=5-1'])}\r\n${lengths(body)}\r\nConnection: ${pick(['close', 'keep-alive', 'Upgrade'])}\r\n\r\n${body}`
      const s = net.connect(server.port, '127.0.0.1', () => { s.write(below(20) ? raw : raw.slice(0, below(raw.length))); if (!below(25)) s.end() })
      s.setTimeout(300, () => s.destroy()); s.on('data', () => {}); s.on('error', () => {}); s.on('close', done)
    })
    const end = Date.now() + 20000; let n = 0
    await Promise.all(Array.from({ length: 24 }, async () => { while (Date.now() < end && server.running) { await one(); n++ } }))
    assert.ok(server.running, `it stopped after ${n} requests with SEED=${seed}:\n${server.log}`)
    assert.equal((await api.get('/Users/Me')).status, 200, `SEED=${seed}`)
  }))

  test('HARD-2 viewers who stop reading, and callers who never finish', () => withServer(async (api, server) => {
    const dir = mkdtempSync(join(tmpdir(), 'wide-')), film = join(dir, 'Big (2020)'); mkdirSync(film); copyFileSync(clip, join(film, 'Big (2020).mp4')); truncateSync(join(film, 'Big (2020).mp4'), 300 << 20)
    try {
      await addLibrary(api, 'Big', 'movies', dir); await api.post('/Library/Refresh'); await until('the film', async () => (await api.items('recursive=true&searchTerm=Big')).TotalRecordCount === 1)
      const { Id } = (await api.items('recursive=true&searchTerm=Big')).Items[0], path = `/Videos/${Id}/stream.mp4?static=true&ApiKey=${api.token}`
      const request = `GET ${path} HTTP/1.1\r\nHost: x\r\n\r\n`
      const stuck = Array.from({ length: 300 }, () => net.connect(server.port, '127.0.0.1'))
      try {
        const signal = AbortSignal.timeout(10000)
        await Promise.all(stuck.map(async (s, i) => {
          await once(s, 'connect', { signal })
          if (i % 2) { s.write('GET /System/Pi'); return }
          s.write(request)
          // Wait for the film to start, leaving the bytes unread.
          await once(s, 'readable', { signal })
          assert.ok(s.readableLength > 0)
        }))
        const before = ticks(server.proc.pid)
        // sleep: measure CPU use for three seconds while nobody reads or finishes a request.
        await sleep(3000)
        assert.ok(ticks(server.proc.pid) - before <= 5, 'it is busy while everyone is stuck')
        assert.ok(await ms(() => api.get('/System/Ping')) < 200, 'others wait')
        const got = await api.get(path); assert.equal(got.buf.length, 300 << 20)
        assert.ok(memory(server.proc.pid) < 60, `${memory(server.proc.pid)} MB`)
      } finally { for (const s of stuck) s.destroy() }
      await until('it to let go of them', () => readdirSync(`/proc/${server.proc.pid}/fd`).length < 60, 10000)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }))

  test('HARD-3 killed while it is saving', () => withServer(async (api, server) => {
    const films = (await api.items('recursive=true&includeItemTypes=Movie')).Items.map(i => i.Id)
    for (let round = 0; round < 8; round++) {
      const kept = new Map(), saving = films.map(async (id, i) => { for (let n = 0; n < 200; n++) { const on = (n + i) % 2 === 0; try { if ((await api.favourite(id, on)).status === 200) kept.set(id, on) } catch { return } } })
      await sleep(50 + round * 40); server.proc.kill('SIGKILL'); await server.exited; await Promise.all(saving)
      await server.start()
      for (const i of (await api.items('recursive=true&includeItemTypes=Movie&enableUserData=true')).Items) assert.equal(typeof i.UserData.IsFavorite, 'boolean')
      assert.equal((await api.get('/Users/Me')).status, 200, 'the sign-in is gone')
      assert.ok(kept.size > 0)
    }
  }))

  test('HARD-1880 a film that ends the server at every scan', () => withServer(async (api, server) => {
    const root = mkdtempSync(join(tmpdir(), 'bad-')), put = n => { mkdirSync(join(root, n)); copyFileSync(clip, join(root, n, `${n}.mp4`)) }, films = async () => (await api.movies()).Items.map(i => i.Name).filter(n => /Fine|Bad/.test(n)).sort(), note = join(server.dir, 'scanning')
    // No file is known that does it, so this is what a server leaves behind that ended there.
    const ended = async (times, path) => { await server.stop(); writeFileSync(note, `${times} ${Buffer.byteLength(path)}\n${path}`); await server.start(); await until('the scan', async () => (await api.get('/Library/VirtualFolders')).json.every(l => l.RefreshStatus === 'Idle')) }
    try {
      put('Fine (2001)'); assert.equal((await addLibrary(api, 'Bad', 'movies', root)).status, 204); await api.post('/Library/Refresh'); await until('one film', async () => (await films()).length === 1)
      await until('the end of the scan', () => /^0 0\n/.test(readFileSync(note, 'utf8')))
      put('Bad (2002)'); await ended(1, join(root, 'Bad (2002)')); assert.equal((await films()).length, 2); assert.doesNotMatch(server.log, /left out/)
      put('Bad (2003)'); await ended(2, join(root, 'Bad (2003)')); assert.equal((await films()).length, 2); assert.match(server.log, /left out.*Bad \(2003\)/)
      // It is remembered, and what is listed stays.
      await ended(2, join(root, 'Bad (2002)')); assert.equal((await films()).length, 2); assert.match(server.log, /left out.*Bad \(2003\)/); assert.match(server.log, /left out.*Bad \(2002\)/)
      renameSync(join(root, 'Bad (2003)'), join(root, 'Bad no more (2003)')); await api.post('/Library/Refresh'); await until('the film with another name', async () => (await films()).length === 3)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }))
  test('HARD-1880 a server that is stopped while a drive hangs blames nothing on it', async () => {
    const before = ['LD_PRELOAD', 'FAULTS', 'HANGS'].map(n => [n, process.env[n]]), far = mkdtempSync(join(tmpdir(), 'far-')), folder = join(far, 'Far (2001)'); process.env.HANGS = folder; const disk = failingDisk()
    try {
      mkdirSync(folder); copyFileSync(clip, join(folder, 'Far (2001).mp4'))
      await withServer(async (api, server) => {
        const kinds = async () => (await api.item((await api.movie('Far')).Id)).MediaSources.length
        assert.equal((await addLibrary(api, 'Far', 'movies', far)).status, 204); await scan(api, 'the film', async () => (await kinds()) === 1)
        copyFileSync(clip, join(folder, 'Far (2001) - 720p.mp4')); disk('hanging')
        // It can't stop by itself, so whoever told it to loses patience.
        for (let i = 0; i < 2; i++) {
          await api.post('/Library/Refresh'); await waitForDrive(server, 1)
          await stopWithStuckDrive(server, 1500); await server.start()
        }
        disk(); server.proc.kill('SIGTERM'); await server.exited; await server.start(); assert.doesNotMatch(server.log, /left out/); await until('what is new in it', async () => (await kinds()) === 2)
      })
    } finally { rmSync(far, { recursive: true, force: true }); for (const [n, v] of before) if (v === undefined) delete process.env[n]; else process.env[n] = v }
  })
  test('LIB-1880 DIFF-1880 names that are no text', () => withServer(async (api, server) => {
    const root = mkdtempSync(join(tmpdir(), 'old-')), latin = n => Buffer.from(`${root}/${n}`, 'latin1')
    try {
      for (const [d, f] of [['Good (2001)', 'Good (2001).mp4'], ['Caf\xe9 (2002)', 'x.mp4'], ['Mixed (2003)', 'M\xe9.mp4']]) { mkdirSync(latin(d)); copyFileSync(clip, latin(`${d}/${f}`)) }
      assert.equal((await addLibrary(api, 'Old', 'movies', root)).status, 204); await api.post('/Library/Refresh'); await until('the good one', async () => (await api.movies()).Items.some(i => i.Name.startsWith('Good')))
      await until('the log', () => /aren't UTF-8.* and 1 more/.test(server.log)); assert.ok(!(await api.movies()).Items.some(i => i.Name.startsWith('Mixed')))
    } finally { rmSync(root, { recursive: true, force: true }) }
  }))
  test('LIB-1881 folders that the server may not read', () => withServer(async (api, server) => {
    const root = mkdtempSync(join(tmpdir(), 'closed-')), closed = ['Anna', 'Bob'].map(n => join(root, n))
    try {
      for (const d of [...closed, join(root, 'Good (2001)')]) { mkdirSync(d); copyFileSync(clip, join(d, 'Good (2001).mp4')) }
      for (const d of closed) chmodSync(d, 0)
      // An administrator of the computer may read everything, so then the server gives that up.
      if (process.getuid() === 0) { const none = '-dac_override,-dac_read_search'; server.under = ['setpriv', `--inh-caps=${none}`, `--bounding-set=${none}`]; await server.restart() }
      assert.equal((await addLibrary(api, 'Home', 'movies', root)).status, 204); await api.post('/Library/Refresh'); await until('the good one', async () => (await api.movies()).Items.some(i => i.Name.startsWith('Good')))
      const said = () => server.log.match(/may not read .*/g) ?? []; await until('the log', () => said().length > 0, 5000)
      assert.match(said()[0], /closed-\w+\/(Anna|Bob) and 1 more, so what is in there is missing/)
      // Once it is allowed to, they come with the next scan, and nothing is said again.
      for (const d of closed) chmodSync(d, 0o755)
      await api.post('/Library/Refresh'); await until('all of them', async () => (await api.movies()).Items.filter(i => i.Path?.startsWith(root) || /^(Good|Anna|Bob)/.test(i.Name)).length >= 3, 15000); assert.equal(said().length, 1)
    } finally { for (const d of closed) chmodSync(d, 0o755); rmSync(root, { recursive: true, force: true }) }
  }))
  test('HARD-4 ffmpeg stops in the middle', () => withServer(async (api, server) => {
    const { Id } = await api.movie('Deep Trench'), device = { MaxStreamingBitrate: 8000000, DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }] }
    for (let i = 0; i < 3; i++) {
      const info = (await api.post(`/Items/${Id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile: device })).json, url = info.MediaSources[0].TranscodingUrl
      const list = (await api.get(url)).text.match(/^[^#\s].*$/m)[0], main = new URL(list, `http://x${url}`), first = (await api.get(main.pathname + main.search)).text.match(/^[^#\s].*$/m)[0], piece = new URL(first, main)
      try { execFileSync('pkill', ['-9', '-P', `${server.proc.pid}`, 'ffmpeg']) } catch { /* It had finished already. */ }
      await until('the first piece after all', async () => (await api.get(piece.pathname + piece.search)).status === 200, 30000)
    }
    assert.ok(server.running)
  }))

  test('HARD-5 SYS-746 a library of 5,000 films', () => withServer(async (api, server) => {
    const dir = mkdtempSync(join(tmpdir(), 'wide-')), words = ['Amber', 'Basalt', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Jasper']
    try {
      const seed = join(dir, 'clip.mp4'), lib = join(dir, 'films'); copyFileSync(clip, seed); mkdirSync(lib)
      for (let i = 0; i < 5000; i++) { const n = `${words[i % 10]} ${words[i / 10 % 10 | 0]} ${i} (${1950 + i % 75})`; mkdirSync(join(lib, n)); linkSync(seed, join(lib, n, `${n}.mp4`)) }
      await addLibrary(api, 'Many', 'movies', lib); await api.post('/Library/Refresh')
      await until('the scan', async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Amber&limit=0')).TotalRecordCount === 950 /* as a first or second word */, 120000)
      const seen = new Set()
      for (let at = 0; at < 5100; at += 100) for (const i of (await api.items(`recursive=true&includeItemTypes=Movie&sortBy=SortName&startIndex=${at}&limit=100`)).Items) { assert.ok(!seen.has(i.Id), 'listed twice'); seen.add(i.Id) }
      assert.ok(seen.size >= 5000)
      // Nobody loses anything when a scan is stopped halfway.
      const task = '/ScheduledTasks/Running/7738148ffcd07979c7ceb148e06b3aed', scan = async () => (await api.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshLibrary')
      await until('the end of it', async () => (await scan()).State === 'Idle', 20000); await api.post(task); await api.del(task); await until('the end of the next', async () => (await scan()).State === 'Idle', 20000)
      assert.equal((await scan()).LastExecutionResult.Status, 'Cancelled'); assert.equal((await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Amber&limit=0')).TotalRecordCount, 950)
      assert.ok(await ms(() => server.restart()) < 5000, 'slow to start')
      assert.ok(memory(server.proc.pid) < 80, `${memory(server.proc.pid)} MB`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }))

  test('HARD-6 a damaged film among good ones', () => withServer(async (api, server) => {
    const dir = mkdtempSync(join(tmpdir(), 'wide-')), whole = readFileSync(clip), next = random(+(process.env.SEED ?? 7))
    try {
      for (let i = 0; i < 200; i++) {
        const d = join(dir, `Broken ${i} (2000)`), b = Buffer.from(whole); mkdirSync(d)
        for (let k = 0; k < 1 + i % 30; k++) b[Math.floor(next() * (i % 2 ? 4000 : b.length))] = Math.floor(next() * 256)
        appendFileSync(join(d, 'film.mp4'), i % 5 ? b : b.subarray(0, Math.floor(next() * b.length)))
      }
      await addLibrary(api, 'Broken', 'movies', dir); await api.post('/Library/Refresh')
      await until('the scan', async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Broken&limit=0')).TotalRecordCount === 200, 120000)
      assert.ok(server.running); assert.equal((await api.signIn(USER, PASS)).status, 200)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }))

  test('HARD-7 long bodies in tiny chunks that never end', () => withServer(async (api, server) => {
    const chunk = '1\r\na\r\n'
    const start = Buffer.from(`POST /System/Ping HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n${chunk.repeat(330000)}`)
    const all = Array.from({ length: 8 }, () => net.connect({ port: server.port, host: '127.0.0.1', noDelay: true }))
    try {
      await Promise.all(all.map(s => new Promise((ok, no) => {
        s.on('error', no)
        s.write(start, err => err ? no(err) : ok())
      })))
      // A write callback can leave megabytes queued. Check the senders first:
      // the server's receive queue can be empty while bytes are still in flight.
      const empty = side => {
        const drained = new Set()
        for (const row of readFileSync('/proc/net/tcp', 'utf8').trim().split('\n').slice(1)) {
          const [, local, remote, state, queues] = row.trim().split(/\s+/)
          const [here, from] = local.split(':'), [there, to] = remote.split(':')
          if (state !== '01' || here !== there) continue // established loopback connections
          const [tx, rx] = queues.split(':')
          if (side === 'send' && parseInt(to, 16) === server.port && parseInt(tx, 16) === 0) drained.add(parseInt(from, 16))
          if (side === 'receive' && parseInt(from, 16) === server.port && parseInt(rx, 16) === 0) drained.add(parseInt(to, 16))
        }
        return all.every(s => drained.has(s.localPort))
      }
      await until('the initial chunks to arrive', () => empty('send'), 5000)
      await until('the server to read them', () => empty('receive'), 5000)
      const before = ticks(server.proc.pid), end = Date.now() + 3000; let worst = 0
      await Promise.all([...all.map(async s => {
        // sleep: each slow sender adds one tiny chunk per millisecond.
        while (Date.now() < end) { s.write(chunk); await sleep(1) }
      }), (async () => {
        // sleep: sample another caller's latency every ten milliseconds.
        while (Date.now() < end) { worst = Math.max(worst, await ms(() => api.get('/System/Ping'))); await sleep(10) }
      })()])
      const spent = ticks(server.proc.pid) - before
      assert.ok(all.every(s => !s.destroyed), 'a slow sender disconnected')
      assert.ok(spent < 90, `${spent} of 300 ticks`); assert.ok(worst < 100, `someone else waited ${worst} ms`)
    } finally { for (const s of all) s.destroy() }
  }))

  test('HARD-8 a crowd of silent strangers', () => withServer(async (api, server) => {
    const dir = mkdtempSync(join(tmpdir(), 'wide-')), film = join(dir, 'Big (2020)'); mkdirSync(film); copyFileSync(clip, join(film, 'Big (2020).mp4')); truncateSync(join(film, 'Big (2020).mp4'), 100 << 20)
    const most = Math.min(4096, (+readFileSync(`/proc/${server.proc.pid}/limits`, 'utf8').match(/open files\s+(\d+)/)[1] - 200) / 2 | 0), open = (first, read) => new Promise(ok => { const s = net.connect(server.port, '127.0.0.1', () => { if (first) s.write(first); if (!read) s.pause(); ok(s) }); s.on('error', () => ok(s)) })
    const newcomer = () => new Promise(done => { let got = ''; const s = net.connect(server.port, '127.0.0.1', () => s.write(`GET /Users/Me?ApiKey=${api.token} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)); s.on('data', d => { got += d }); s.on('error', () => {}); s.setTimeout(3000, () => s.destroy()); s.on('close', () => done(got.slice(9, 12))) })
    const web = (await api.get('/web/peebee.wasm')).status === 200 ? '/web/peebee.wasm' : '/web/'
    try {
      await addLibrary(api, 'Big', 'movies', dir); await api.post('/Library/Refresh'); await until('the film', async () => (await api.items('recursive=true&searchTerm=Big')).TotalRecordCount === 1)
      const { Id } = (await api.items('recursive=true&searchTerm=Big')).Items[0]
      const viewer = await open(`GET /Videos/${Id}/stream.mp4?static=true&ApiKey=${api.token} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)
      const app = await open(`GET /socket?ApiKey=${api.token} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`, true); let left = false; app.on('data', () => {}).on('close', () => { left = true })
      for (const [name, first] of [['silent', ''], ['half a head', 'GET /Sys'], ['a file they never read', `GET ${web} HTTP/1.1\r\nHost: x\r\n\r\n`]]) {
        const all = []; while (all.length < most + 200) all.push(...await Promise.all(Array.from({ length: 200 }, () => open(first))))
        for (let i = 0; i < 5; i++) assert.equal(await newcomer(), '200', name)
        for (const s of all) s.destroy()
      }
      assert.ok(!left, 'the app lost its live updates'); let got = 0; await new Promise((ok, no) => { viewer.on('data', d => { got += d.length }).on('end', ok).on('error', no); viewer.resume() }); assert.ok(got > 100 << 20, `the film stopped after ${got} bytes`); app.destroy()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }))

  test('HARD-9 nobody waits while a large scan is saved', () => withServer(async (api, server) => {
    const dir = mkdtempSync(join(tmpdir(), 'wide-'))
    try {
      const seed = join(dir, 'clip.mp4'), lib = join(dir, 'films'); copyFileSync(clip, seed); mkdirSync(lib)
      for (let i = 0; i < 20000; i++) { const n = `Crowd ${i} (${1950 + i % 75})`; mkdirSync(join(lib, n)); linkSync(seed, join(lib, n, `${n}.mp4`)) }
      const count = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Crowd&limit=0')).TotalRecordCount
      await addLibrary(api, 'Crowd', 'movies', lib); await api.post('/Library/Refresh')
      let worst = 0, first = 0
      await until('the scan', async () => { worst = Math.max(worst, await ms(async () => { const n = await count(); first ||= n })); return first }, 120000)
      // All of them come at once, and the scan counts as going on until they do.
      assert.equal(first, 20000)
      assert.ok((await api.get('/Library/VirtualFolders')).json.every(l => l.RefreshStatus === 'Idle'))
      const said = server.log.match(/everybody waited \d+ ms/g) ?? []
      assert.ok(worst < 150, `somebody waited ${Math.round(worst)} ms (${said.join(', ') || 'no long turn in the server log'})`)
      await server.restart(); assert.equal(await count(), 20000)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }))

  test('FOUND-3 Jellyfin goes first', { timeout: 200000 }, async t => {
    const jellyfin = () => new Promise(done => { const s = createSocket('udp4'); s.on('error', () => done(null)); s.on('message', (m, r) => s.send('{"Name":"den"}', r.port, r.address)); s.bind(7359, '0.0.0.0', () => done(s)) })
    let other = await jellyfin(); if (!other) return t.skip('another server is running here'); await new Promise(r => other.close(r))
    const s = new Server(); s.dir = mkdtempSync(join(tmpdir(), 'wide-')); s.port = await freePort(); s.url = `http://127.0.0.1:${s.port}`; s.public = true
    const run = async f => { try { await s.start(); await f() } finally { s.proc.kill('SIGTERM'); await s.exited } }
    try {
      await run(async () => {
        // sleep: it must still be silent near the end of Jellyfin's minute.
        await sleep(57000)
        assert.deepEqual(await lookFor(), [])
        const answer = await until('Peebee to answer discovery', async () => (await lookFor())[0], 5000)
        assert.equal(answer.Address, s.url)
      })
      // Start Jellyfin after Peebee is answering HTTP. Test who answers
      // discovery only once Peebee has actually tried to take the port.
      await run(async () => {
        other = await jellyfin(); assert.ok(other, 'the port was taken')
        try {
          const warning = new RegExp(`won't find this one.*port ${s.port}`)
          const signal = AbortSignal.timeout(63000)
          while (!warning.test(s.log)) await once(s.proc.stderr, 'data', { signal })
          assert.deepEqual(await lookFor(), [{ Name: 'den' }])
        } finally { other.close() }
      })
    } finally { rmSync(s.dir, { recursive: true, force: true }) }
  })

  test('SYS-2901 a disk that keeps everybody waiting is in the log and in the report', async () => {
    const before = [process.env.LD_PRELOAD, process.env.FAULTS], disk = failingDisk()
    try {
      await withServer(async (api, server) => {
        const save = v => api.post(`/DisplayPreferences/zebra?userId=${api.userId}&client=w`, { CustomPrefs: { v } }), said = () => server.log.match(/everybody waited .*/g) ?? []
        assert.equal((await save('fast')).status, 204); assert.deepEqual(said(), [])
        disk('slow'); for (const v of ['a', 'b', 'c']) assert.equal((await save(v)).status, 204); disk()
        // Three times within ten seconds, and said once.
        assert.equal(said().length, 1, said().join('; ')); const [, ms] = said()[0].match(/^everybody waited (\d+) ms for POST displaypreferences\/zebra$/); assert.ok(ms >= 200 && ms < 5000, ms)
        const report = execFileSync(server.command()[0], ['--data', server.dir, '--report'], { encoding: 'utf8' }); assert.match(report, new RegExp(`^\\S+ \\S+ ${ms} ms, POST displaypreferences$`, 'm')); assert.doesNotMatch(report, /zebra/)
      })
    } finally { for (const [i, n] of ['LD_PRELOAD', 'FAULTS'].entries()) if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i] }
  })
  test('HARD-1200 HARD-1201 a full disk loses nothing, and needs no restart', async () => {
    const before = [process.env.LD_PRELOAD, process.env.FAULTS], disk = failingDisk()
    try {
      await withServer(async (api, server) => {
        const film = (await api.items('recursive=true&includeItemTypes=Movie,Episode')).Items.find(i => i.RunTimeTicks > 3e9), add = name => api.post('/Users/New', { Name: name, Password: `${name}-1` }), save = v => api.post(`/DisplayPreferences/x?userId=${api.userId}&client=w`, { CustomPrefs: { v } })
        for (const [n, how] of ['full', 'broken'].entries()) {
          const ann = `ann${n}`, bob = `bob${n}`; assert.equal((await add(ann)).status, 200)
          disk(how); assert.equal((await save('lost')).status, 500)
          assert.equal((await add(bob)).status, 200); const bobs = await api.anon(`phone${n}`).as(`phone${n}`, bob, `${bob}-1`)
          assert.equal((await api.report('/Progress', film.Id, 100 + n)).status, 204)
          const at = (150 + n) * 1e7; assert.equal((await api.report('/Stopped', film.Id, 150 + n)).status, 204)
          // Films go on playing.
          assert.equal((await api.get(`/Videos/${film.Id}/stream?static=true`, { headers: { Range: 'bytes=0-99' } })).status, 206)
          disk(); await until('saving again', async () => (await within(2000, save(`kept${n}`))).status === 204, 5000)
          await server.restart()
          assert.equal((await bobs.get('/Users/Me')).status, 200, `${how}: signed out`)
          assert.equal((await api.state(film.Id)).PlaybackPositionTicks, at, `${how}: where the film was stopped`)
          for (const name of [ann, bob]) assert.equal((await api.anon().signIn(name, `${name}-1`)).status, 200, `${how}: ${name} is gone`)
          assert.equal((await api.get(`/DisplayPreferences/x?userId=${api.userId}&client=w`)).json.CustomPrefs.v, `kept${n}`)
        }
      })
    } finally { for (const [i, n] of ['LD_PRELOAD', 'FAULTS'].entries()) if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i] }
  })

  test('SYS-7404 SYS-7405 a backup and a restart on a full disk, and with a drive that hangs', { timeout: 60000 }, async () => {
    const before = ['LD_PRELOAD', 'FAULTS', 'HANGS'].map(n => [n, process.env[n]]), far = mkdtempSync(join(tmpdir(), 'far-')); process.env.HANGS = far; const disk = failingDisk()
    try {
      await withServer(async (api, server) => {
        const back = n => until('the server is back', async () => (await fetch(`${server.url}/System/Info/Public`).catch(() => null))?.status === 200 && server.log.split('peebee: http://').length > n, 10000), post = async (path, body) => (await api.post(path, body)).status, name = (await api.post('/Backup/Create', {})).json.Path.split('/').at(-1)
        // It isn't the backup's fault, and nothing ends because of it.
        disk('full'); assert.equal(await post('/Backup/Create', {}), 500); assert.equal(await post('/Backup/Restore', { ArchiveFileName: name }), 500); assert.doesNotMatch(server.log, /damaged/); assert.equal(await post('/System/Restart'), 204); await back(2); assert.equal((await api.get('/Users/Me')).status, 200)
        disk(); await until('saving again', async () => await post(`/DisplayPreferences/x?userId=${api.userId}&client=w`, { CustomPrefs: {} }) === 204, 5000)
        // A scan is stuck with the drive for ever, and with it the old server. Whoever started it sees it fail, and starts it again.
        mkdirSync(join(far, 'Far (2001)')); copyFileSync(clip, join(far, 'Far (2001)', 'Far (2001).mp4')); assert.equal((await addLibrary(api, 'Far', 'movies', far)).status, 204); disk('hanging'); await api.post('/Library/Refresh'); await until('the scan hangs', () => /faults: drive blocked/.test(server.log), 5000); const began = Date.now()
        assert.equal(await post('/System/Restart'), 204); await server.exited; assert.equal(server.proc.signalCode, 'SIGALRM'); assert.ok(Date.now() - began < 25000); disk(); await server.start(); assert.equal((await api.get('/Users/Me')).status, 200)
      })
    } finally { disk(); rmSync(far, { recursive: true, force: true }); for (const [n, v] of before) if (v === undefined) delete process.env[n]; else process.env[n] = v }
  })

  test('HARD-1202 HARD-1203 films that come while the disk fails, and a start that is impossible', async () => {
    const names = ['LD_PRELOAD', 'FAULTS', 'FAULTS_FOLDER'], before = names.map(n => process.env[n])
    const disk = failingDisk(), films = mkdtempSync(join(tmpdir(), 'wide-'))
    process.env.FAULTS_FOLDER = films
    try {
      await withServer(async (api, server) => {
        const put = n => { mkdirSync(join(films, n)); copyFileSync(clip, join(films, n, `${n}.mp4`)) }, count = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Late&limit=0')).TotalRecordCount
        put('Late 0 (2000)'); await addLibrary(api, 'Late', 'movies', films, true); await api.post('/Library/Refresh'); await until('the first', async () => await count() === 1)
        for (const [n, how] of ['full', 'broken', 'no handles'].entries()) {
          // Keep the fault until this scan actually fails. The previous
          // scan's error may already be in the log.
          const failed = how === 'no handles' ? 'faults: no handle for the library' : 'could not save the scan:'
          const signal = AbortSignal.timeout(10000)
          disk(how)
          try {
            put(`Late ${n + 1} (2000)`)
            let log = ''
            while (!log.includes(failed)) {
              const [chunk] = await once(server.proc.stderr, 'data', { signal })
              log = log.slice(-failed.length) + chunk
            }
          } finally { disk() }
          await until(`the film that came with ${how}`, async () => await count() === n + 2, 10000)
        }
        await server.stop(); disk('unreadable')
        await assert.rejects(server.start(), /could not start: the database in .* can't be opened .*Is the disk full/)
        disk(); await server.start(); assert.equal(await count(), 4)
      })
    } finally { rmSync(films, { recursive: true, force: true }); for (const [i, n] of names.entries()) if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i] }
  })

  test('HLS-14 one who waits in vain costs nobody else anything', { timeout: 120000 }, () => withServer(async api => {
    await scan(api, 'the films', async () => (await api.movie('Long Drift'))?.RunTimeTicks > 0)
    const DeviceProfile = { DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264', AudioCodec: 'aac' }] }
    const r = await api.post(`/Items/${(await api.movie('Long Drift')).Id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile, EnableDirectPlay: false, AllowVideoStreamCopy: false }), lines = (t, base) => t.split('\n').filter(l => l && l[0] !== '#').map(l => new URL(l, base))
    const get = (u, signal) => fetch(u, { signal }), [main] = lines(await (await get(new URL(r.json.MediaSources[0].TranscodingUrl, api.url))).text(), new URL(r.json.MediaSources[0].TranscodingUrl, api.url)), all = lines(await (await get(main)).text(), main)
    // Asked for and left again, as after each jump. That one is never made, because the next jump goes elsewhere.
    const left = Date.now(); await get(all[350], AbortSignal.timeout(10)).then(() => assert.fail('that was too quick'), () => {}); assert.equal((await get(all[5])).status, 200)
    await sleep(58500) // sleep: a minute is how long the server lets anyone wait
    const said = []; for (let n = 60; Date.now() - left < 62000; n = n > 300 ? 20 : n + 41) said.push((await get(all[n])).status); assert.ok(said.length > 4 && said.every(s => s === 200), said.join())
  }))
  test('HLS-14 who asks for two pieces at once gets both, also when all the ffmpegs were busy', { timeout: 60000 }, () => withServer(async (api, server) => {
    await scan(api, 'the films', async () => (await api.movie('Long Drift'))?.RunTimeTicks > 0)
    const { Id } = await api.movie('Long Drift'), DeviceProfile = { DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264', AudioCodec: 'aac' }] }
    const busy = () => { try { return execFileSync('pgrep', ['-P', `${server.proc.pid}`, 'ffmpeg'], { encoding: 'utf8' }).trim().split('\n').map(Number) } catch { return [] } }, lines = (t, base) => t.split('\n').filter(l => l && l[0] !== '#').map(l => new URL(l, base))
    const viewer = async () => {
      const { json } = await api.post(`/Items/${Id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile, EnableDirectPlay: false, AllowVideoStreamCopy: false }), master = new URL(json.MediaSources[0].TranscodingUrl, api.url), [main] = lines(await (await fetch(master)).text(), master)
      return { session: json.PlaySessionId, all: lines(await (await fetch(main)).text(), main) }
    }
    // Six viewers whose ffmpegs stand still, so that none has a piece to spare.
    const six = [], gone = new AbortController()
    for (let i = 0; i < 6; i++) { const v = await viewer(), before = new Set(busy()); six.push(v); fetch(v.all[100], { signal: gone.signal }).catch(() => {}); process.kill(await until('its ffmpeg', () => busy().find(p => !before.has(p)), 5000), 'SIGSTOP') }
    const { all } = await viewer(), asked = []; for (const n of [200, 201]) { asked.push(within(10000, fetch(all[n]))); await sleep(100) } // sleep: in this order
    await api.call('DELETE', `/Videos/ActiveEncodings?deviceId=${api.device}&playSessionId=${six[0].session}`)
    assert.deepEqual((await Promise.all(asked)).map(r => r.status), [200, 200]); gone.abort()
  }))
  test('HLS-1340 the check of what the graphics chip can do', async () => {
    const [bin] = Server.prototype.command.call({ dir: tmpdir(), port: 1 }), left = () => readdirSync('/tmp').filter(n => n.includes('peebee-check')), before = left()
    const p = spawn(bin, ['--check-video'], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', bad = ''; p.stdout.on('data', d => { out += d }); p.stderr.on('data', d => { bad += d })
    assert.equal(await new Promise(r => p.on('close', r)), 0, bad); assert.equal(bad, '')
    for (const kind of ['H.264, 1080p', 'HEVC, 1080p', 'HEVC 10 bit, 1080p', 'AV1, 1080p', 'AV1 10 bit, 1080p', 'VP9, 1080p', 'HEVC 10 bit in HDR, 4K']) assert.match(out, new RegExp(`\\n${kind} to \\d+p\\n  (in software: \\d+\\.\\d times as fast as it plays, \\d+\\.\\d processors busy|can't be tried)`))
    assert.match(out, /\nH\.264, 1080p to 720p\n  in software: \d/); assert.match(out, /subtitles drawn in, in software: \d/); assert.match(out, /\nChip: /); assert.match(out, /That is all/)
    assert.ok(!out.includes('/tmp') && !out.includes(homedir() + '/')); assert.deepEqual(left(), before)
  })

  test('HLS-1341 HLS-1342 films are converted on the graphics chip, and in software when it fails', async () => {
    // Nobody here has such a chip: `chip.sh` stands in for it. Each second of the film is brighter than the last, in halves as from television.
    const chip = mkdtempSync(join(tmpdir(), 'chip-')), films = join(chip, 'films'), says = mode => writeFileSync(join(chip, 'mode'), mode); mkdirSync(join(films, 'Stairs (2001)'), { recursive: true }); mkdirSync(join(films, 'Subbed (2002)'), { recursive: true }); mkdirSync(join(films, 'Bright (2003)'), { recursive: true }); mkdirSync(join(chip, 'bin'))
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', "color=black:s=320x180:r=25:d=12,geq=lum='30+15*floor(N/25)':cb=128:cr=128", '-f', 'lavfi', '-i', 'sine=300:d=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-flags', '+ildct+ilme', '-x264opts', 'tff=1', '-pix_fmt', 'yuv420p', join(films, 'Stairs (2001)/Stairs (2001).mkv')])
    // Minimal PGS picture subtitle and HDR10 clip to cover overlay_vaapi and Vulkan -> hybrid -> software fallback.
    const seg = (t, b, p) => { const o = Buffer.alloc(13 + b.length); o.write('PG', 0); o.writeUInt32BE(Math.round(t * 90000), 2); o[10] = p; o.writeUInt16BE(b.length, 11); b.copy(o, 13); return o }
    const pcs = Buffer.alloc(19); pcs.writeUInt16BE(320, 0); pcs.writeUInt16BE(180, 2); pcs[4] = 0x10; pcs[7] = 0x80; pcs[10] = 1; pcs.writeUInt16BE(80, 15); pcs.writeUInt16BE(120, 17)
    const wds = Buffer.alloc(10); wds[0] = 1; wds.writeUInt16BE(80, 2); wds.writeUInt16BE(120, 4); wds.writeUInt16BE(80, 6); wds.writeUInt16BE(20, 8)
    const pds = Buffer.from([0, 0, 1, 235, 128, 128, 255]), line = Buffer.from([0, 0x40, 80, 1, 0, 0]), img = Buffer.concat(Array.from({ length: 20 }, () => line))
    const ods = Buffer.alloc(11 + img.length); ods[3] = 0xc0; ods.writeUIntBE(img.length + 4, 4, 3); ods.writeUInt16BE(80, 7); ods.writeUInt16BE(20, 9); img.copy(ods, 11)
    const clr = Buffer.alloc(11); clr.writeUInt16BE(320, 0); clr.writeUInt16BE(180, 2); clr[4] = 0x10
    writeFileSync(join(chip, 'box.sup'), Buffer.concat([seg(0.5, pcs, 0x16), seg(0.5, wds, 0x17), seg(0.5, pds, 0x14), seg(0.5, ods, 0x15), seg(0.5, Buffer.alloc(0), 0x80), seg(3.5, clr, 0x16), seg(3.5, Buffer.alloc(0), 0x80)]))
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=24:d=4', '-f', 'lavfi', '-i', 'sine=300:d=4', '-i', join(chip, 'box.sup'), '-map', '0:v', '-map', '1:a', '-map', '2:s', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-c:s', 'copy', join(films, 'Subbed (2002)/Subbed (2002).mkv')])
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=4', '-f', 'lavfi', '-i', 'sine=300:d=4', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=none:hdr10=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc', '-pix_fmt', 'yuv420p10le', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-c:a', 'aac', join(films, 'Bright (2003)/Bright (2003).mkv')])
    symlinkSync(fileURLToPath(new URL('chip.sh', import.meta.url)), join(chip, 'bin/ffmpeg')); says('works')
    const s = await Server.fresh({ env: { CHIP: chip, PATH: `${join(chip, 'bin')}:${process.env.PATH}` } })
    try {
      await finishSetup(s.url); const api = await new Api(s.url).as('chip'); await addLibrary(api, 'Films', 'movies', films); await scan(api, 'the films', async () => (await api.movies()).Items.filter(i => i.RunTimeTicks > 0).length === 3)
      const byName = n => api.movies().then(r => r.Items.find(i => i.Name.startsWith(n)).Id), Id = await byName('Stairs'), subId = await byName('Subbed'), hdrId = await byName('Bright')
      for (const [mode, used] of [['off', ['software']], ['works', ['chip']], ['refuses', ['chip', 'software']], ['stops', ['chip', 'software']], ['hangs', ['chip', 'software']]]) {
        // It is off until somebody turns it on.
        if (mode === 'works') { const at = '/System/Configuration/encoding', now = (await api.get(at)).json; assert.equal((await api.post(at, { ...now, HardwareAccelerationType: 'vaapi', VaapiDevice: join(chip, 'renderD128') })).status, 204) }
        says(mode); writeFileSync(join(chip, 'log'), ''); s.log = ''
        const { json } = await api.post(`/Items/${Id}/PlaybackInfo?userId=${api.userId}`, { MaxStreamingBitrate: 3000000, AllowVideoStreamCopy: false, DeviceProfile: { DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264', AudioCodec: 'aac' }] } })
        const list = new URL(json.MediaSources[0].TranscodingUrl.replace('master', 'main'), s.url), pieces = (await (await fetch(list)).text()).split('\n').filter(l => l && !l.startsWith('#')), film = join(chip, 'out.ts'); writeFileSync(film, '')
        for (const p of pieces) { const r = await fetch(new URL(p, list)); assert.equal(r.status, 200, `${mode}: ${p.split('?')[0]}`); appendFileSync(film, Buffer.from(await r.arrayBuffer())) }
        const light = [...execFileSync('ffmpeg', ['-v', 'quiet', '-i', film, '-vf', 'scale=1:1,format=yuv420p,extractplanes=y', '-f', 'rawvideo', '-'])], seconds = light.map(v => Math.round((v - 30) / 15))
        assert.ok(light.length >= 298 && light.length <= 302, `${mode}: ${light.length} pictures`); assert.ok(seconds.every((v, i) => Math.abs(v - Math.floor(i / 25)) <= (i % 25 < 2 || i % 25 > 22 ? 1 : 0)), `${mode}: ${seconds}`)
        assert.deepEqual(readFileSync(join(chip, 'log'), 'utf8').trim().split('\n'), used, mode); assert.equal(/graphics chip .* failed/.test(s.log), !['off', 'works'].includes(mode), `${mode}: ${s.log}`)
      }
      // Drawn-in picture subtitles use overlay_vaapi, and fall back to software when the chip refuses.
      for (const [mode, used] of [['works', ['chip-overlay']], ['refuses', ['chip-overlay', 'software']]]) {
        says(mode); writeFileSync(join(chip, 'log'), ''); s.log = ''
        const { json } = await api.post(`/Items/${subId}/PlaybackInfo?userId=${api.userId}`, { AllowVideoStreamCopy: false, SubtitleStreamIndex: 2, DeviceProfile: { DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264', AudioCodec: 'aac' }], SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }] } })
        const list = new URL(json.MediaSources[0].TranscodingUrl.replace('master', 'main'), s.url), pieces = (await (await fetch(list)).text()).split('\n').filter(l => l && !l.startsWith('#'))
        for (const p of pieces) assert.equal((await fetch(new URL(p, list))).status, 200, `sub ${mode}`)
        assert.deepEqual(readFileSync(join(chip, 'log'), 'utf8').trim().split('\n'), used, `sub ${mode}`)
      }
      // HDR tries Vulkan libplacebo, steps down to hybrid VA-API + software LUT when Vulkan fails (and remembers it), then falls back to software.
      for (const [mode, used] of [['works', ['vulkan']], ['novulkan', ['vulkan', 'hybrid']], ['refuses', ['hybrid', 'software']]]) {
        says(mode); writeFileSync(join(chip, 'log'), ''); s.log = ''
        const { json } = await api.post(`/Items/${hdrId}/PlaybackInfo?userId=${api.userId}`, { AllowVideoStreamCopy: false, DeviceProfile: { DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264', AudioCodec: 'aac' }] } })
        const list = new URL(json.MediaSources[0].TranscodingUrl.replace('master', 'main'), s.url), pieces = (await (await fetch(list)).text()).split('\n').filter(l => l && !l.startsWith('#'))
        for (const p of pieces) assert.equal((await fetch(new URL(p, list))).status, 200, `hdr ${mode}`)
        assert.deepEqual(readFileSync(join(chip, 'log'), 'utf8').trim().split('\n'), used, `hdr ${mode}`)
      }
    } finally { await s.close(); rmSync(chip, { recursive: true, force: true }) }
  })

  test('HARD-1204 converting a film on a full disk', async () => {
    const before = [process.env.LD_PRELOAD, process.env.FAULTS], disk = failingDisk()
    try {
      await withServer(async api => {
        const film = (await api.items('recursive=true&includeItemTypes=Movie')).Items.sort((a, b) => b.RunTimeTicks - a.RunTimeTicks)[0]
        const piece = async (session, n) => {
          const at = `/Videos/${film.Id}/main.m3u8?mediaSourceId=${film.Id}&videoCodec=h264&audioCodec=aac&videoBitRate=300000&maxHeight=240&segmentContainer=ts&playSessionId=${session}&ApiKey=${api.token}`
          const u = new URL((await api.get(at)).text.split('\n').filter(l => l && !l.startsWith('#'))[n], `${api.url}/Videos/${film.Id}/`); return api.get(u.pathname + u.search)
        }
        const right = (await piece('before', 2)).buf.length; assert.ok(right > 1000)
        for (const how of ['full', 'broken']) {
          disk(how, 100, true); assert.equal((await piece(how, 2)).status, 500, how); disk()
          // The same player goes on once there is room, and so does a new one.
          for (const session of [how, `after ${how}`]) { const r = await piece(session, 2); assert.deepEqual([r.status, r.buf.length], [200, right], session) }
        }
      })
    } finally { for (const [i, n] of ['LD_PRELOAD', 'FAULTS'].entries()) if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i] }
  })

  test('HARD-1205 a start on a full or read-only disk', async () => {
    const before = [process.env.LD_PRELOAD, process.env.FAULTS], disk = failingDisk()
    try {
      await withServer(async (api, server) => {
        const film = (await api.items('recursive=true&includeItemTypes=Movie,Episode')).Items.find(i => i.RunTimeTicks > 3e9), copies = () => readdirSync('/dev/shm').filter(n => n.startsWith('peebee-'))
        const save = v => api.post(`/DisplayPreferences/x?userId=${api.userId}&client=w`, { CustomPrefs: { v } }), here = copies()
        for (const [n, how] of ['full', 'broken', 'read-only'].entries()) {
          await server.stop(); disk(how); await server.start()
          assert.match(server.log, /nothing can be saved at the moment/); assert.deepEqual(copies(), here, 'a copy of the database is left')
          assert.equal((await api.get('/Users/Me')).status, 200, how); assert.equal((await api.anon(`tv${n}`).signIn()).status, 200, how)
          assert.equal((await api.get(`/Videos/${film.Id}/stream?static=true`, { headers: { Range: 'bytes=0-99' } })).status, 206, how)
          assert.equal((await api.report('/Stopped', film.Id, 100 + n)).status, 204); assert.equal((await save('lost')).status, 500, how)
          disk(); await until('saving again', async () => (await save(how)).status === 204, 5000); await server.restart()
          assert.equal((await api.state(film.Id)).PlaybackPositionTicks, (100 + n) * 1e7, how)
          assert.equal((await api.get(`/DisplayPreferences/x?userId=${api.userId}&client=w`)).json.CustomPrefs.v, how)
        }
      })
    } finally { for (const [i, n] of ['LD_PRELOAD', 'FAULTS'].entries()) if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i] }
  })

  test('HARD-1206 HARD-1207 a network drive that hangs', async () => {
    const before = ['LD_PRELOAD', 'FAULTS', 'HANGS'].map(n => [n, process.env[n]]), far = mkdtempSync(join(tmpdir(), 'far-')); process.env.HANGS = far; const disk = failingDisk()
    try {
      mkdirSync(join(far, 'Far (2001)')); copyFileSync(clip, join(far, 'Far (2001)/Far (2001).mp4'))
      await withServer(async (api, server) => {
        const film = (await api.items('recursive=true&includeItemTypes=Movie,Episode')).Items.find(i => i.RunTimeTicks > 3e9)
        assert.equal((await addLibrary(api, 'Far', 'movies', far)).status, 204)
        // Someone looks through the drive, and a scan does.
        disk('hanging'); await api.post('/Library/Refresh'); const looks = api.get(`/Environment/DirectoryContents?path=${encodeURIComponent(far)}&includeFiles=true`)
        await waitForDrive(server, 2)
        assert.equal((await within(3000, api.anon('tv').signIn())).status, 200); assert.equal((await within(3000, api.get(`/Videos/${film.Id}/stream?static=true`, { headers: { Range: 'bytes=0-9' } }))).status, 206)
        disk(); assert.equal((await within(3000, looks)).status, 200); await until('the scan', async () => (await api.get('/Library/VirtualFolders')).json.every(l => l.RefreshStatus === 'Idle'))
        // It is told to stop while a scan is stuck, and killed when it doesn't.
        const previous = blocked(server)
        disk('hanging'); await api.post('/Library/Refresh'); await waitForDrive(server, previous + 1)
        assert.equal((await api.report('/Progress', film.Id, 123)).status, 204)
        await stopWithStuckDrive(server, 3000); disk(); await server.start()
        assert.equal((await api.state(film.Id)).PlaybackPositionTicks, 123e7)
      })
    } finally { rmSync(far, { recursive: true, force: true }); for (const [n, v] of before) if (v === undefined) delete process.env[n]; else process.env[n] = v }
  })

  test('HARD-1212 the copy of the day on a full disk', async () => {
    const before = [process.env.LD_PRELOAD, process.env.FAULTS], disk = failingDisk()
    try {
      // With a file where the copies go, it can't be made with room on the disk either.
      for (const possible of [true, false]) await withServer(async (api, server) => {
        const save = v => api.post(`/DisplayPreferences/x?userId=${api.userId}&client=w`, { CustomPrefs: { v } })
        const at = join(server.dir, 'copies'), copies = () => { try { return readdirSync(at).filter(f => f.endsWith('.db')).length } catch { return 0 } }
        await server.stop()
        rmSync(at, { recursive: true, force: true })
        if (!possible) writeFileSync(at, '')
        await server.start(); disk('full')
        assert.equal((await save('lost')).status, 500)
        assert.equal(copies(), 0)
        // sleep: without a previous copy, the first one falls due one second after startup.
        await sleep(1000)
        assert.equal(copies(), 0)
        disk()
        // sleep: it has to answer all through two seconds
        for (let i = 0; i < 20; i++) { assert.equal((await within(3000, api.get('/Users/Me'))).status, 200); await sleep(100) }
        await until('saving again', async () => (await within(3000, save('kept'))).status === 204, 5000)
        await until('the copy, or why there is none', () => possible ? copies() === 1 : /there is no copy of the database for today/.test(server.log), 5000)
        assert.equal((await within(3000, api.get('/Users/Me'))).status, 200)
      })
    } finally { for (const [i, n] of ['LD_PRELOAD', 'FAULTS'].entries()) if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i] }
  })

  test('HARD-1213 the copy of the day of a large database', async () => {
    await withServer(async (api, server) => {
      await server.stop(); const at = join(server.dir, 'peebee.db'), copies = join(server.dir, 'copies'), made = () => existsSync(copies) && readdirSync(copies).some(f => f.endsWith('.db'))
      // As large as that of 200,000 films, with something that the server doesn't look at.
      const db = new DatabaseSync(at); db.exec("CREATE TABLE filler(id TEXT PRIMARY KEY, what TEXT); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600000) INSERT INTO filler SELECT hex(randomblob(16)), hex(randomblob(100)) FROM n; PRAGMA wal_checkpoint(TRUNCATE)")
      const t = performance.now(); assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); const reading = performance.now() - t; db.close()
      rmSync(copies, { recursive: true, force: true }); await server.start(); let worst = 0
      await until('the copy', async () => { const s = performance.now(); assert.equal((await api.get('/Users/Me')).status, 200); worst = Math.max(worst, performance.now() - s); return made() }, 20000)
      assert.ok(worst < reading / 2, `somebody waited for ${worst.toFixed()} ms, and reading it takes ${reading.toFixed()} ms`)
    })
  })

  test('HARD-1211 more viewers than ffmpegs', () => withServer(async (api, server) => {
    const film = await api.movie('Long Drift'), deep = await api.movie('Deep Trench'), at = u => u.pathname + u.search
    const pieces = async n => { const u = `/Videos/${film.Id}/main.m3u8?mediaSourceId=${film.Id}&videoCodec=h264&audioCodec=aac&videoBitRate=300000&maxHeight=240&segmentContainer=ts&playSessionId=crowd${n}&ApiKey=${api.token}`; return (await api.get(u)).text.split('\n').filter(l => l && !l.startsWith('#')).map(l => at(new URL(l, `${api.url}/Videos/${film.Id}/`))) }
    const all = await Promise.all(Array.from({ length: 16 }, (_, n) => pieces(n))), got = []
    // Everybody jumps somewhere else at the same moment, twice, and somebody wants to read along.
    for (const more of [3, 20]) got.push(...await Promise.all([...all.map((p, n) => api.get(p[(n * 5 + more) % p.length])), ...(more === 3 ? [api.get(`/Videos/${deep.Id}/${deep.Id}/Subtitles/2/0/Stream.vtt`)] : [])]))
    assert.deepEqual([...new Set(got.map(r => r.status))], [200]); assert.ok(got.every(r => r.buf.length > 0))
    // It counts right, too: once everyone has gone, no ffmpeg is left.
    for (let n = 0; n < 16; n++) await api.call('DELETE', `/Videos/ActiveEncodings?deviceId=e2e-admin&playSessionId=crowd${n}`)
    await until('the ffmpegs to end', () => { try { return !execFileSync('pgrep', ['-P', `${server.proc.pid}`, 'ffmpeg']).length } catch { return true } }, 10000)
  }))

  test('HARD-1208 HARD-1209 a film on a network drive that hangs', async () => {
    const before = ['LD_PRELOAD', 'FAULTS', 'HANGS'].map(n => [n, process.env[n]]), far = mkdtempSync(join(tmpdir(), 'far-')); process.env.HANGS = far; const disk = failingDisk()
    try {
      const dir = join(far, 'Far (2001)'), whole = join(dir, 'Far (2001).mp4'); mkdirSync(dir); copyFileSync(clip, whole); copyFileSync(join(MEDIA, 'movies/Red Tide (2019)/poster.jpg'), join(dir, 'poster.jpg'))
      const rest = randomBytes(64 << 20); rest.writeUInt32BE(rest.length); rest.write('free', 4); appendFileSync(whole, rest)
      await withServer(async (api, server) => {
        const near = (await api.items('recursive=true&includeItemTypes=Movie,Episode')).Items.find(i => i.RunTimeTicks > 3e9)
        const fine = async () => { assert.equal((await within(3000, api.get(`/Videos/${near.Id}/stream?static=true`, { headers: { Range: 'bytes=0-9' } }))).status, 206); assert.equal((await within(3000, api.anon('tv').signIn())).status, 200) }
        assert.equal((await addLibrary(api, 'Far', 'movies', far)).status, 204); await api.post('/Library/Refresh')
        const film = await until('the film', async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Far')).Items.find(i => i.RunTimeTicks && i.ImageTags.Primary))
        const at = `/Videos/${film.Id}/stream?static=true`, start = () => api.get(at, { headers: { Range: 'bytes=0-9' } })
        // Someone has begun to watch, and is as slow as a television.
        const r = await fetch(`${api.url}${at}&ApiKey=${api.token}`), body = r.body.getReader(), got = [(await body.read()).value]; disk('hanging'); await fine()
        // Others begin, look at the poster or add the drive once more.
        const waiting = [start(), start(), start(), start()]
        // Count the four readers before the poster and library can add their own blocked calls.
        await waitForDrive(server, 4)
        const poster = api.get(`/Items/${film.Id}/Images/Primary`), second = addLibrary(api, 'Second', 'movies', far)
        await fine()
        // sleep: far.Crews refuses a new order only after more than five seconds without progress.
        await sleep(5001)
        assert.equal((await within(1000, start())).status, 503); await fine(); disk()
        for (const w of waiting) assert.equal((await within(3000, w)).status, 206)
        assert.equal((await within(3000, poster)).buf.length, statSync(join(dir, 'poster.jpg')).size); assert.equal((await within(3000, second)).status, 204)
        for (let p; !(p = await body.read()).done;) got.push(p.value)
        assert.ok(Buffer.concat(got).equals(readFileSync(whole)), 'the film differs')
        // This 503 must come from a read that reached the drive, not another refusal at the door.
        const previous = blocked(server)
        disk('hanging')
        const [response] = await Promise.all([within(70000, start()), waitForDrive(server, previous + 1)])
        assert.equal(response.status, 503)
        disk(); await until('the drive', async () => (await start()).status === 206, 5000)
      })
    } finally { rmSync(far, { recursive: true, force: true }); for (const [n, v] of before) if (v === undefined) delete process.env[n]; else process.env[n] = v }
  })

  test('HARD-1210 a film that is deleted while it plays', () => withServer(async (api, server) => {
    const dir = mkdtempSync(join(tmpdir(), 'wide-')), device = { MaxStreamingBitrate: 200000000, DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }] }
    const pieces = async id => { const url = (await api.post(`/Items/${id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile: device })).json.MediaSources[0].TranscodingUrl, list = (await api.get(url)).text.match(/^[^#\s].*$/m)[0], main = new URL(list, `http://x${url}`); return (await api.get(main.pathname + main.search)).text.match(/^[^#\s].*$/gm).map(l => { const u = new URL(l, main); return u.pathname + u.search }) }
    try {
      const film = join(dir, 'Short Life (2020)'); mkdirSync(film); copyFileSync(`${MEDIA}/movies/Long Drift (2010)/Long Drift (2010).mp4`, join(film, 'Short Life (2020).mp4'))
      const read = join(dir, 'Short Story (2021)'); mkdirSync(read); copyFileSync(`${MEDIA}/movies/Deep Trench (2023)/Deep Trench (2023).mkv`, join(read, 'Short Story (2021).mkv'))
      await addLibrary(api, 'Short', 'movies', dir); await api.post('/Library/Refresh')
      const { Id } = await until('the film', async () => (await api.items('recursive=true&searchTerm=Short%20Life')).Items.find(i => i.RunTimeTicks > 0)), all = await pieces(Id)
      assert.equal((await api.get(all[0])).status, 200)
      // The library isn't watched, so the server still lists it.
      const story = await until('the other', async () => (await api.items('recursive=true&searchTerm=Short%20Story')).Items.find(i => i.RunTimeTicks > 0))
      rmSync(film, { recursive: true }); rmSync(read, { recursive: true })
      assert.equal((await api.get(`/Videos/${story.Id}/${story.Id}/Subtitles/2/0/Stream.vtt`)).status, 404)
      assert.equal((await api.get(all.at(-1))).status, 404); assert.equal((await api.get(all.at(-1))).status, 404)
      const other = await pieces((await api.movie('Long Drift')).Id); assert.equal((await api.get(other.at(-1))).status, 200); assert.ok(server.running)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }))

  test('HARD-12000 an ffmpeg that the system ends', async () => {
    const path = process.env.PATH, tmp = mkdtempSync(join(tmpdir(), 'full-')), tools = join(tmp, 'tools'), films = join(tmp, 'films'), full = join(tmp, 'no-memory'); mkdirSync(tools)
    for (const name of ['ffmpeg', 'ffprobe']) { const real = execFileSync('sh', ['-c', `command -v ${name}`]).toString().trim(); writeFileSync(join(tools, name), `#!/bin/sh\n[ -e '${full}' ] && kill -9 $$\nexec '${real}' "$@"\n`, { mode: 0o755 }) }
    mkdirSync(join(films, 'Old (1990)'), { recursive: true }); execFileSync('ffmpeg', ['-v', 'error', '-i', clip, '-t', '8', '-c:v', 'mpeg4', '-an', join(films, 'Old (1990)/Old (1990) - A.avi')]); copyFileSync(join(films, 'Old (1990)/Old (1990) - A.avi'), join(films, 'Old (1990)/Old (1990) - B.avi'))
    process.env.PATH = `${tools}:${path}`
    try {
      await withServer(async (api, server) => {
        const film = (await api.items('recursive=true&includeItemTypes=Movie')).Items.sort((a, b) => b.RunTimeTicks - a.RunTimeTicks)[0], fill = () => writeFileSync(full, ''), room = () => rmSync(full)
        const piece = async n => {
          const at = `/Videos/${film.Id}/main.m3u8?mediaSourceId=${film.Id}&videoCodec=h264&audioCodec=aac&videoBitRate=300000&maxHeight=240&segmentContainer=ts&playSessionId=tv&ApiKey=${api.token}`
          const u = new URL((await api.get(at)).text.split('\n').filter(l => l && !l.startsWith('#'))[n], `${api.url}/Videos/${film.Id}/`); return api.get(u.pathname + u.search)
        }
        fill(); assert.equal((await piece(1)).status, 500); assert.match(server.log, /could not convert .*the system ended ffmpeg, most likely because it ran out of memory/)
        room(); assert.equal((await piece(1)).status, 200)
        // A film comes at the worst moment.
        fill(); assert.equal((await api.post('/Library/VirtualFolders?name=Old&collectionType=movies', { LibraryOptions: { PathInfos: [{ Path: films }] } })).status, 204); await api.post('/Library/Refresh')
        const old = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Old&fields=MediaSources')).Items[0]
        const { Id } = await until('the film', old); assert.match(server.log, /could not read .*Old.*the system ended ffmpeg/)
        assert.notEqual((await api.get(`/Items/${Id}/Images/Primary`)).status, 200); room()
        await until('its lengths', async () => { const s = (await old()).MediaSources; return s.length === 2 && s.every(m => m.RunTimeTicks > 7e7) }, 20000)
        await until('its picture', async () => (await api.get(`/Items/${Id}/Images/Primary`)).status === 200, 5000)
      })
    } finally { process.env.PATH = path; rmSync(tmp, { recursive: true, force: true }) }
  })

  test('HARD-12001 no ffmpeg', async () => {
    const path = process.env.PATH, tmp = mkdtempSync(join(tmpdir(), 'without-')), tools = join(tmp, 'tools'), films = join(tmp, 'films'), real = ['ffmpeg', 'ffprobe'].map(n => [n, execFileSync('sh', ['-c', `command -v ${n}`]).toString().trim()]); mkdirSync(tools)
    mkdirSync(join(films, 'Old (1990)'), { recursive: true }); execFileSync('ffmpeg', ['-v', 'error', '-i', clip, '-t', '8', '-c:v', 'mpeg4', '-an', join(films, 'Old (1990)/Old (1990).avi')]); process.env.PATH = tools
    try {
      await withServer(async (api, server) => {
        assert.match(server.log, /ffmpeg isn't installed/)
        const film = (await api.items('recursive=true&includeItemTypes=Movie')).Items.sort((a, b) => b.RunTimeTicks - a.RunTimeTicks)[0], piece = async session => {
          const at = `/Videos/${film.Id}/main.m3u8?mediaSourceId=${film.Id}&videoCodec=h264&audioCodec=aac&videoBitRate=300000&maxHeight=240&segmentContainer=ts&playSessionId=${session}&ApiKey=${api.token}`
          const u = new URL((await api.get(at)).text.split('\n').filter(l => l && !l.startsWith('#'))[1], `${api.url}/Videos/${film.Id}/`); return (await api.get(u.pathname + u.search)).status
        }
        assert.equal((await api.get(`/Videos/${film.Id}/stream?static=true`, { headers: { Range: 'bytes=0-9' } })).status, 206); assert.equal(await piece('tv'), 503)
        await addLibrary(api, 'Old', 'movies', films); await api.post('/Library/Refresh'); const old = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Old')).Items[0]; await until('the film', old)
        for (const [n, at] of real) symlinkSync(at, join(tools, n))
        assert.equal(await piece('tv'), 200); await api.post('/Library/Refresh'); await until('its length', async () => (await old()).RunTimeTicks > 7e7, 5000)
      })
    } finally { process.env.PATH = path; rmSync(tmp, { recursive: true, force: true }) }
  })

  test('HARD-34900 where to begin reading a damaged recording', () => withServer(async api => {
    const seed = +(process.env.SEED ?? Date.now() % 1e9), next = random(seed), below = n => Math.floor(next() * n), tmp = mkdtempSync(join(tmpdir(), 'damaged-')); console.log(`HARD-34900 seed ${seed}`)
    try {
      const x264 = ['-c:v', 'libx264', '-x264-params', 'open-gop=1:keyint=20:bframes=3'], how = { Aa: ['ts', ...x264], Bb: ['ts', '-c:v', 'mpeg2video', '-bf', '2', '-g', '25'], Cc: ['ts', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:keyint=30'], Dd: ['m2ts', ...x264, '-f', 'mpegts', '-mpegts_m2ts_mode', '1'] }, films = []
      for (const [name, [end, ...more]] of Object.entries(how)) { const f = join(tmp, `${name} (2001)`, `${name} (2001).${end}`); mkdirSync(join(tmp, `${name} (2001)`)); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=30', '-f', 'lavfi', '-i', 'sine=300:d=30', '-pix_fmt', 'yuv420p', '-c:a', 'mp2', ...more, f]); films.push({ name, f, good: readFileSync(f), step: end === 'ts' ? 188 : 192 }) }
      await addLibrary(api, 'Damaged', 'movies', tmp); const all = async () => (await api.movies()).Items.filter(i => i.RunTimeTicks > 0); await scan(api, 'the films', async () => { const l = await all(); return films.every(f => { f.id = l.find(i => i.Name.startsWith(f.name))?.Id; return f.id }) })
      const put = (b, at, v) => { if (at < b.length) b[at] = v }, damage = [
        (b, step) => { for (let i = below(40) + 1; i--;) put(b, below(b.length), below(256)); return b },
        // Each packet still begins as it should, and says something wrong.
        (b, step, skip) => { for (let i = below(300) + 1; i--;) put(b, below(b.length / step) * step + skip + 1 + below(20), below(256)); return b },
        (b, step, skip) => { for (let p = skip; p < b.length; p += step) if (next() < 0.3) { put(b, p + 3, 48); put(b, p + 4, below(256)) } return b },
        (b, step, skip) => { const p = below(b.length / step) * step + skip; for (let i = 4; i < 188; i++) put(b, p + i, [0, 0, 1, 255][below(4)]); return b },
        b => b.subarray(0, below(b.length)),
        b => { const p = below(b.length); return Buffer.concat([b.subarray(0, p), b.subarray(p + below(500))]) },
        // Its clock goes back in the middle.
        (b, step) => Buffer.concat([b.subarray(below(b.length / step) * step), b.subarray(0, below(b.length / step) * step)])]
      const said = {}
      for (let n = 0; n < 3000; n++) {
        const { id, f, good, step } = films[n % films.length], kind = below(damage.length), b = damage[kind](Buffer.from(good), step, step - 188), at = [0, below(30e6), 9e15][below(3)]; writeFileSync(f, b)
        const r = await within(1000, api.get(`/Peebee/Videos/${id}/Key?at=${at}`)), what = `seed ${seed}, question ${n}, damage ${kind}, at ${at}: ${r.status} ${r.text}`
        assert.ok(r.status === 404 || r.status === 200 && r.json.Byte >= 0 && r.json.Byte < b.length && r.json.Byte % step === 0 && !(r.json.Next <= r.json.Time), what); said[r.status] = (said[r.status] ?? 0) + 1
      }
      // Or it would only have been asked about films that nothing can be said of.
      assert.ok(said[200] > 600 && said[404] > 300, JSON.stringify(said))
    } finally { rmSync(tmp, { recursive: true, force: true }) }
  }))
  test('HARD-34901 a film over a bad line', () => withServer(async (api, server) => {
    const seed = +(process.env.SEED ?? Date.now() % 1e9), next = random(seed), tmp = mkdtempSync(join(tmpdir(), 'line-')), f = join(tmp, 'Long (2001)', 'Long (2001).mp4'); console.log(`HARD-34901 seed ${seed}`); mkdirSync(join(tmp, 'Long (2001)'))
    // A film, and as much after it as a player reads for a while.
    const make = () => Buffer.concat([readFileSync(clip), randomBytes(12e6)]); let film = make(); writeFileSync(f, film); let door
    try {
      await addLibrary(api, 'Line', 'movies', tmp)
      // Long Drift is already there before the scan.
      await scan(api, 'Long', () => api.movie('Long'))
      const id = (await api.movie('Long')).Id; door = await openDoor(server.url)
      const held = () => readdirSync(`/proc/${server.proc.pid}/fd`).filter(n => { try { return readlinkSync(`/proc/${server.proc.pid}/fd/${n}`).startsWith(tmp) } catch { return false } }).length
      // It asks again from where it was, when the line ends or nothing has come for a second.
      const read = async (during = () => {}) => {
        let got = [], at = 0, stamp, size = Infinity
        for (let tries = 0; at < size; tries++) {
          assert.ok(tries < 300, `seed ${seed}: only ${at} of ${size} bytes came`); const stop = new AbortController(); let timer; const fresh = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), 1000) }; fresh()
          try {
            const r = await fetch(`${door.url}/Videos/${id}/stream?static=true`, { signal: stop.signal, headers: { Authorization: `MediaBrowser Token="${api.token}"`, Range: `bytes=${at}-`, ...stamp ? { 'If-Range': stamp } : {} } })
            // sleep: a player doesn't ask again at once when it was refused.
            if (r.status === 503 || r.status === 502) { await r.body?.cancel(); await sleep(20); continue }
            // The whole film although a part was asked for: it is another one.
            if (r.status === 200) { got = []; at = 0 } else { assert.equal(r.status, 206); assert.match(r.headers.get('content-range'), new RegExp(`^bytes ${at}-`)) }
            stamp = r.headers.get('last-modified'); size = at + +r.headers.get('content-length')
            for await (const b of r.body) { got.push(b); at += b.length; fresh(); await during(at) }
            // sleep: nor when the line was cut.
          } catch (e) { if (e instanceof assert.AssertionError) throw e; await sleep(20) } finally { clearTimeout(timer) }
        }
        return Buffer.concat(got)
      }
      const quiet = () => until('the server to let go of the film', () => held() === 0, 10000)
      // Each kind of trouble by itself, and that it really happened.
      for (const how of [{ after: 3e6, cut: true }, { after: 2e6, hang: Infinity }, { rate: 2e7 }, { late: 300 }, { refuse: 503 }]) { const n = door.log.length; door.next(how); assert.ok((await read()).equals(film), JSON.stringify(how)); assert.equal(door.log.length - n, how.cut || how.hang || how.refuse ? 2 : 1); if (how.cut) assert.deepEqual([door.log[n].given, door.log[n].ended, door.log[n + 1].from], [3e6, 'cut', 3e6]) }
      door.always(trouble(next)); for (let n = 0; n < 6; n++) assert.ok((await read()).equals(film), `seed ${seed}`); door.always({}); await quiet()
      let once = false; assert.ok((await read(async at => { if (at > 4e6 && !once) { once = true; await door.shut(); await server.stop(); await server.start(); await door.open() } })).equals(film)); assert.ok(once); await quiet()
      // If-Range compares whole seconds. Give the replacement a distinct date.
      const other = make(), later = Math.floor(statSync(f).mtimeMs / 1000) + 1
      writeFileSync(`${f}.new`, other); utimesSync(`${f}.new`, later, later)
      const n = door.log.length; once = false; door.next({ after: 5e6, cut: true })
      const mixed = await read(at => { if (at > 1e6 && !once) { once = true; renameSync(`${f}.new`, f) } })
      assert.ok(once && mixed.equals(other), 'not the new film alone'); await quiet()
      assert.deepEqual(door.log.slice(n).map(l => [l.range, l.status, l.ended]), [
        ['bytes=0-', 206, 'cut'], ['bytes=5000000-', 200, 'whole']
      ])
      assert.ok(door.log.every(l => !JSON.stringify(l).includes(api.token)))
    } finally { await door?.close(); rmSync(tmp, { recursive: true, force: true }) }
  }))
})

// Its sound by itself, as in sound.test.mjs, and at last the whole app.
describe('the sound of our own player', { concurrency: false }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'sound-')), f = join(dir, 'film')
  after(() => rmSync(dir, { recursive: true, force: true }))
  const near = (marks, p, from) => { const late = apart(marks, p).filter(m => m.after > from); assert.ok(late.length > 2, `only ${late.length} seconds were heard`); assert.deepEqual(late.filter(m => !(Math.abs(m.off) < 40)), []) }
  const back = (room, p, since) => { const next = apart(room.marks(), p).find(m => m.after > since); assert.ok(next && next.after < since + 3000 + 1000, `heard again ${next?.after} ms after the start`) }

  test('HARD-34940 the sound server is killed, and later stops answering', async () => {
    chirps(f, 60); const room = await new Room().open()
    try {
      const p = play(room, f, ['0:at=0.5', '22000:end']); await p.at(2000); room.server.kill('SIGKILL'); await once(room.server, 'exit'); rmSync(join(room.dir, 'pulse/native'), { force: true }); await p.at(4000)
      await room.open(); const again = (Number(process.hrtime.bigint()) - p.began()) / 1e6; await room.listen(); await p.at(again + 6000)
      room.server.kill('SIGSTOP'); await p.at(again + 10000); room.server.kill('SIGCONT'); const third = (Number(process.hrtime.bigint()) - p.began()) / 1e6; await p.done; await room.further(200)
      back(room, p, again); back(room, p, third); near(room.marks().filter(m => (m.at - p.began()) / 1e6 < again + 6000 || (m.at - p.began()) / 1e6 > third + 3000), p, again)
    } finally { room.close() }
  })
  test('HARD-34941 the sound of a film on a busy computer', async () => {
    chirps(f, 60); const room = await new Room().open(), busy = Array.from({ length: 2 * cpus().length }, () => spawn('sh', ['-c', 'while :; do :; done']))
    try { await room.listen(); const p = play(room, f, ['0:at=0.5', '5000:at=30.5', '10000:end']); await p.done; await room.further(200); near(room.marks(), p, 0) } finally { for (const b of busy) b.kill('SIGKILL'); room.close() }
  })
  for (const kind of ['pulse', 'pipewire'])
    test(`HARD-34942 a hundred changes at random moments (${kind})`, async t => {
      let seed = Math.floor(Date.now() / 86400000); t.diagnostic(`seed ${seed}`); const any = n => (seed = (seed * 1103515245 + 12345) % 2147483648, Math.floor(seed / 2147483648 * n))
      const what = ['0:at=0']; let at = 0, held = false
      for (let i = 0; i < 100; i++) {
        at += 1 + any(400); const k = any(4)
        if (k === 0 || held) { what.push(`${at}:${held ? 'go' : 'hold'}`); held = !held } else if (k === 1) what.push(`${at}:speed=${[.5, .75, 1, 1.5, 2][any(5)]}`); else what.push(`${at}:at=${1 + any(20)}`)
      }
      // PipeWire works in blocks of 21 ms if nobody listens closely, and faults only showed then. PulseAudio's recording
      // has clicks of its own that way, which the speakers don't have.
      hum(f, 60); let room = await new Room(kind).open()
      try { await room.listen('a', kind === 'pipewire' ? 100 : 10); await room.further(200); const p = play(room, f, [...what, `${at + 500}:end`]); await p.done; await room.further(200); assert.deepEqual(clicks(room, p), [], what.join(' ')) } finally { room.close() }
      chirps(f, 60); room = await new Room(kind).open()
      try { await room.listen(); await room.further(200); const p = play(room, f, [...what, `${at + 100}:go`, `${at + 200}:at=30.5`, `${at + 5200}:end`]); await p.done; await room.further(200); near(room.marks(), p, at + 200) } finally { room.close() }
    })
  test('APP-3230 the quality goes up again when the line is better, and not too early', { skip: !existsSync(join(import.meta.dirname, '../build/peebee-client')) && 'run clients/build.sh native first' }, async t => {
    const { Eye } = await import('./eye.mjs'), films = join(dir, 'follows'), room = await new Room().open(); let server, door, person, eye
    // One that our player can't decode, so that the server converts it.
    mkdirSync(join(films, 'Line'), { recursive: true }); chirps(f, 240); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', numbered('long.mp4'), '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', f, '-map', '0:v', '-map', '1:a', '-c:v', 'wmv2', '-b:v', '3M', '-g', '120', '-c:a', 'libopus', '-b:a', '192k', join(films, 'Line/Line.mkv')])
    process.env.PULSE_SERVER = room.env.PULSE_SERVER
    try {
      server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('follows'); await addLibrary(api, 'Films', 'movies', films); await scan(api, 'the film', async () => (await api.movies()).Items.some(i => i.RunTimeTicks))
      door = await openDoor(server.url); person = new Person(door.url); assert.equal((await api.post('/Peebee/Protocol', { On: true })).status, 204); const app = await person.open()
      await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.click('Line', 'button')
      eye = await Eye.open(app.display); eye.tell('watch 0 0 1280 720'); await room.listen(); await room.further(100); await app.click('Play', 'button'); const shown = () => eye.seen.filter(s => s.top >= 0); await until('it plays', () => shown().length > 72, 10000)
      const pieces = () => door.log.filter(l => /hls1/.test(l.path) && l.status === 200), first = pieces()[0].rate
      door.always({ rate: 80000 }); await sleep(25000); door.always({}); await sleep(50000) // sleep: it is watched, slow and then good
      const all = pieces(), changes = all.filter((l, i) => i && l.rate !== all[i - 1].rate), size = l => l.rate || Infinity, up = changes.findIndex((l, i) => size(l) > (i ? size(changes[i - 1]) : first || Infinity)), said = changes.map(l => `${l.rate} at ${Math.round((l.t - all[0].t) / 1000)} s`)
      t.diagnostic(`from ${first}: ${said}`); assert.ok(up > 0, `it goes down and up again: ${said}`); assert.ok(changes[up].t - changes[up - 1].t >= 30000, `not within half a minute: ${said}`); assert.ok(changes.length <= 4, `${said}`)
      const seen = shown(), odd = seen.slice(1).map((s, i) => [s.top - seen[i].top, Math.round(s.t - seen[i].t)]).filter(([step, ms]) => step < 1 || step > 3 || ms > 400); assert.deepEqual(odd, [], 'every picture in its turn, and it never stands still')
      const heard = room.marks().map(m => m.second); assert.ok(heard.length > 70, `${heard}`); assert.ok(heard.slice(1).every((n, i) => n === heard[i] + 1), `${heard}`)
    } finally { eye?.close(); await person?.leave(); await door?.close(); await server?.close(); room.close() }
  })
  test('HARD-34943 random keys while a film plays in the app', { skip: !existsSync(join(import.meta.dirname, '../build/peebee-client')) && 'run clients/build.sh native first' }, async t => {
    // eye.mjs builds the eye when it is loaded, and needs more of the system than the other tests here.
    const { Eye } = await import('./eye.mjs')
    let seed = Math.floor(Date.now() / 86400000); t.diagnostic(`seed ${seed}`); const any = n => (seed = (seed * 1103515245 + 12345) % 2147483648, Math.floor(seed / 2147483648 * n))
    const films = join(dir, 'films'), { times, numbers } = truth('long.mp4'), room = await new Room().open(); let server, person, eye
    mkdirSync(join(films, 'Lips'), { recursive: true }); chirps(f, 240); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', numbered('long.mp4'), '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', f, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', join(films, 'Lips/Lips.mp4')])
    process.env.PULSE_SERVER = room.env.PULSE_SERVER
    try {
      server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('keys'); await addLibrary(api, 'Films', 'movies', films); await scan(api, 'the film', async () => (await api.movies()).Items.some(i => i.RunTimeTicks))
      person = new Person(server.url); const app = await person.open(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.click('Lips', 'button')
      eye = await Eye.open(app.display); eye.tell('watch 0 0 1280 720'); await room.listen(); await room.further(100); await app.click('Play', 'button'); await until('the first picture', () => eye.seen.some(s => s.top >= 0), 8000)
      const end = performance.now() + 60000, press = key => eye.press(`key ${key}`), hushes = []; let still = false, down = 0
      while (performance.now() < end) {
        for (let n = any(3) ? 1 : 2 + any(6); n > 0; n--) { const hushed = hushes.length % 2, key = ['Right', 'Right', 'Left', 'space', 'm', ...hushed ? ['m', 'm'] : [down < 10 ? 'Down' : 'Up', 'Up']][any(7)]
          if (key === 'space') still = !still; if (key === 'Down') down++; if (key === 'Up') down = Math.max(0, down - 1); const t = await press(key); if (key === 'm') hushes.push(t); await sleep(any(4) ? any(120) : any(500)) }
        if (still) { await press('space'); still = false }
        if (hushes.length % 2 && any(2)) hushes.push(await press('m'))
        await sleep(1300 + any(3000))
      }
      await room.further(300); const place = new Map(numbers.map((n, i) => [n, times[i]])), calm = t => t > eye.presses[0] && t + 560 < room.zero / 1e6 + room.bytes / 192 && !eye.presses.some(p => p > t - 1000 && p < t + 560)
      const seen = eye.seen.filter(s => Number.isInteger(place.get(s.top)) && calm(s.t) && hushes.filter(h => h < s.t).length % 2 === 0).map(s => ({ second: place.get(s.top), t: s.t })), marks = room.marks().map(m => ({ second: m.second, t: m.at / 1e6 })).filter(m => calm(m.t)), alone = (a, b) => a.filter(x => !b.some(y => y.second === x.second && Math.abs(y.t - x.t) < 60))
      t.diagnostic(`${eye.presses.length} presses, ${marks.length} seconds heard`); assert.ok(marks.length > 10, `only ${marks.length} seconds were heard undisturbed`)
      // One at the edge of being disturbed counts for one side only.
      const edge = x => eye.presses.some(p => Math.abs(p - (x.t - 1000)) < 60 || Math.abs(p - (x.t + 560)) < 60)
      assert.deepEqual({ heard: alone(marks, seen).filter(x => !edge(x)), shown: alone(seen, marks).filter(x => !edge(x)) }, { heard: [], shown: [] }, 'the sound is not with its picture')
    } finally { delete process.env.PULSE_SERVER; eye?.close(); await person?.leave(); if (server?.running) await server.close(); room.close() }
  })
})
