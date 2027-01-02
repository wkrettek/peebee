// The client behaviours in SPEC.md. Run with CLIENT=web or CLIENT=native: the steps are the same.
import { sup } from './boxes.mjs'
import { before, after, afterEach } from 'node:test'
import { test } from './shard.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { createServer, request } from 'node:http'
import { createServer as createTcp } from 'node:net'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { bars, lights } from './boxes.mjs'
import { MEDIA, PASS, USER, addLibrary, plain, readyServer, scan, sleep, talking, until } from './lib.mjs'
import { CLIENT, Person } from './clients.mjs'
import { openDoor } from './door.mjs'
import { Server, TARGET } from './server.mjs'
import { screenSaver } from './saver.mjs'

let server, api, door, person, app
/// A proxy between client and server, so tests can cut the connection or see what passes.
class Door {
  static async open(target, port = 0) {
    const d = new Door(); d.shut = false; d.log = []; d.queue = []; d.sockets = new Set(); d.met = d.far = 0
    d.http = createServer((req, res) => {
      if (d.shut || d.loses?.test(req.url)) {
        if (req.url.includes('/PlaybackInfo')) d.droppedStream = true
        return req.socket.destroy()
      }
      d.log.push(`${req.method} ${req.url}`); (req.socket.asked ??= []).push(req.url.split('?')[0])
      if (req.url === '/System/Info/Public') d.first ??= req.socket.asked
      if (req.headers.authorization || req.headers['x-emby-authorization'] || req.headers['x-emby-token']) d.identified = true
      if (d.desk && /^\/Peebee\/Report/.test(req.url)) return d.report(req, res)
      // As a proxy does whose server is gone.
      if (d.lost) { req.resume(); res.writeHead(502, { 'content-type': 'text/html' }); return res.end('<html>502</html>') }
      const pass = () => {
        const u = new URL(target), grow = d.grows?.test(req.url)
        const up = request({ host: u.hostname, port: u.port, method: req.method, path: req.url, headers: grow ? { ...req.headers, 'accept-encoding': 'identity' } : req.headers }, async r => {
          // The server made the change. Only the proxy saw its answer.
          if (d.dropReply?.test(req.url)) { d.dropReply = null; r.resume(); res.writeHead(502); return res.end() }
          // Hold the answer, so it still says what was true before a later request.
          if (d.holdReply?.test(req.url)) {
            d.holdReply = null
            const body = Buffer.concat(await r.toArray())
            d.queue.push(() => { res.writeHead(r.statusCode, r.headers); res.end(body) })
            return
          }
          if (!grow) { res.writeHead(r.statusCode, r.headers); return r.pipe(res) }
          // As long as the list of a very large library, for those who take it compressed.
          d.packed = /gzip/.test(req.headers['accept-encoding']); const text = JSON.stringify({ More: 'x'.repeat(12e6), ...JSON.parse(Buffer.concat(await r.toArray())) })
          res.writeHead(200, { 'content-type': 'application/json', ...(d.packed ? { 'content-encoding': 'gzip' } : {}) }); res.end(d.packed ? gzipSync(text) : text)
        })
        up.on('error', () => res.destroy()); res.on('close', () => up.destroy()); req.pipe(up)
      }
      if (d.held?.test(req.url)) d.queue.push(pass)
      // It takes that long to connect. Whoever gives up before has said nothing.
      else if (d.far && /^\/Sessions\/Playing/.test(req.url)) setTimeout(() => { if (!req.socket.destroyed) pass() }, d.far)
      else pass()
    })
    // The socket by which a server says what is new passes as it is.
    d.http.on('upgrade', (req, near, first) => {
      if (d.shut || d.lost || d.mute) return near.destroy()
      const u = new URL(target), up = request({ host: u.hostname, port: u.port, path: req.url, headers: req.headers })
      up.on('error', () => near.destroy()); up.on('response', r => { near.end(`HTTP/1.1 ${r.statusCode} No\r\nContent-Length: 0\r\n\r\n`); r.resume() })
      up.on('upgrade', (r, far, rest) => {
        d.line = near; d.lines = (d.lines ?? 0) + 1
        near.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')}\r\n`); near.write(rest); far.write(first); far.pipe(near); near.pipe(far)
        for (const [a, b] of [[near, far], [far, near]]) { a.on('error', () => b.destroy()); a.on('close', () => b.destroy()) }
      }); up.end()
    })
    d.http.on('connection', s => { d.met++; d.sockets.add(s); s.on('close', () => d.sockets.delete(s)) })
    await new Promise(r => d.http.listen(port, '127.0.0.1', r)); d.url = `http://127.0.0.1:${d.http.address().port}`
    return d
  }
  /// Stands in for the part of the server that sends reports. `desk` is `{ on, says, refuse, got }`: what it answers, and what it was sent.
  async report(req, res) {
    const say = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
    if (this.desk.missing) { res.writeHead(404); return res.end() }
    if (req.method === 'GET') return say({ On: this.desk.on ?? true, To: 'someone/peebee', Token: !!this.desk.token })
    const body = Buffer.concat(await req.toArray()).toString()
    if (/Settings/.test(req.url)) { this.desk.token = JSON.parse(body).Token; res.writeHead(204); return res.end() }
    if (/Preview/.test(req.url)) return say({ Title: 'A report', Text: this.desk.preview ?? `This goes out\n${body}` })
    this.desk.got.push(body)
    if (this.holdReply?.test(req.url)) await new Promise(go => this.queue.push(go))
    if (this.desk.refuse) { res.writeHead(this.desk.refuse); return res.end() }
    say(this.desk.says ?? { State: 'Sent', Number: 7, Url: 'https://github.com/someone/peebee/issues/7' })
  }
  /// Keeps requests whose address looks like this waiting, until `open`.
  hold(what) { this.held = what }
  open() { this.held = this.holdReply = null; for (const go of this.queue.splice(0)) go() }
  cut() { this.shut = true; this.droppedStream = false; for (const s of this.sockets) s.destroy() }
  mend() { this.shut = this.lost = this.mute = false; this.far = 0; this.loses = this.grows = this.desk = this.dropReply = null }
  close() { this.cut(); return new Promise(r => this.http.close(r)) }
}

before(async () => { ({ server, admin: api } = await readyServer()); door = await Door.open(server.url) }, { timeout: 120000 })
after(async () => { await door?.close(); await server?.close() })
afterEach(async () => { await person?.leave(); person = app = null; door.mend(); door.open() })

/// One behaviour, with a new person who has never used the client and nothing watched yet.
const scenario = (title, fn, ms = 60000) => test(`${title} [${CLIENT}]`, { timeout: ms }, async () => {
  for (const i of (await api.items('recursive=true&includeItemTypes=Movie,Episode')).Items) { await api.watched(i.Id, false); await api.favourite(i.Id, false) }
  person = new Person(door.url); app = await person.open()
  try { await fn(); await app.check() } catch (e) {
    const f = join(process.env.E2E_SHOTS ?? '/tmp', `${CLIENT}-${title.split(' ')[0]}.png`)
    await app?.screenshot(f).then(() => { e.message += `\n(screen: ${f})` }).catch(() => {})
    throw e
  }
})
// What isn't watching, and leaving. From Home, or from Settings itself.
const settings = async () => { await app.click('Settings', 'button'); await app.see('Settings', { role: 'heading' }) }
const out = async () => { await until('Settings or the way there', async () => await app.find('Settings', 'heading') || await app.find('Settings', 'button')); if (!await app.find('Settings', 'heading')) await settings(); await app.click('Sign out', 'button') }
const signIn = async (name = USER, pass = PASS) => { await app.fill('Name', name); await app.fill('Password', pass); await app.click('Sign in', 'button') }
const home = async () => { await signIn(); await app.see('Movies', { role: 'button' }) }
// Native reports a button inside the window while it is still moving.
const scrollToEnd = async name => {
  const { height } = await app.size()
  await app.key('end')
  let previous
  await until(`${name} settled inside the window`, async () => {
    const button = await app.find(name, 'button')
    const settled = button && button.y === previous
    previous = button?.y
    return settled && button.y >= 0 && button.y + button.h <= height
  }, 5000)
}
/// Opens a library. Home shows some of the same films, so wait until it is really the library's.
const library = async name => { await app.click(name, 'button'); await app.see(name, { role: 'heading' }) }
/// Opens a film's page from its library.
const film = async name => { await library('Movies'); await app.click(name, 'button'); await app.see('Play', { role: 'button' }) }
const play = async (name, button = 'Play') => { await film(name); await app.click(button, 'button'); await app.see('Pause', { role: 'button', ms: 20000 }) }
// Home takes the player's Back position while the film's details are open.
const backToLibrary = async name => {
  await app.click('Back', 'button'); await app.see('Home', { role: 'button' })
  await app.click('Back', 'button'); await app.gone('Home'); await app.see(name, { role: 'heading' })
}
const movie = name => api.movie(name)
// Jellyfin gathers for a minute what is new before it tells anyone.
const SLOW = TARGET === 'jellyfin' ? 100000 : 15000

const COLOURS = { 'Red Tide': c => c.r > 150 && c.g < 90 && c.b < 90, 'Blue Reef': c => c.b > 150 && c.r < 90 && c.g < 90, 'Deep Trench': c => c.r > 150 && c.b > 150 && c.g < 90, 'Long Drift': c => c.b > 70 && c.r < 60 && c.g < 60 }
const shows = (name, ms = 20000) => until(`the picture of ${name}`, async () => COLOURS[name](await app.picture()), ms)
const moves = async () => { const a = await app.position(); await until('the time to move', async () => (await app.position()) > a, 8000) }
// The position can show a jump before the film has started. Let Long Drift play before skipping to a resume point.
const skipToForty = async () => {
  const end = Date.now() + 8000
  await until('Long Drift to start playing', async () => (await app.position()) > 0, 8000)
  for (const at of [10, 20, 30, 40]) {
    await app.key('right')
    await until(`the jump to ${at} s`, async () => (await app.position()) >= at, end - Date.now())
  }
}
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, not within ${by} of ${b}`)

// --- starting and signing in ------------------------------------------------------------------
scenario('APP-1 the sign-in form asks who you are', async () => {
  for (const n of ['Name', 'Password']) await app.see(n, { role: 'textbox' })
  await app.see('Sign in', { role: 'button' })
  assert.equal(!!(await app.find('Server', 'textbox')), CLIENT === 'native')
  await tabTo('Sign in'); await app.key('enter'); await app.see('Enter your name')
})
scenario('APP-2 the password is never shown', async () => {
  await app.fill('Name', USER); await app.fill('Password', PASS)
  assert.equal((await app.find('Name')).value, USER)
  const box = await app.find('Password'); assert.equal(box.secret, true); assert.ok(!JSON.stringify(await app.controls()).includes(PASS))
})
scenario('APP-3 a wrong password says so and keeps the name', async () => {
  const button = () => app.see('Sign in', { role: 'button' }), y = (await button()).y
  await signIn(USER, 'wrong'); await app.see('Wrong name or password')
  assert.equal((await app.find('Name', 'textbox')).value, USER)
  near((await button()).y, y, 1, 'Sign in after a mistake')
  await app.fill('Password', PASS); await app.gone('Wrong name or password', 2000)
  door.hold(/AuthenticateByName/i)
  try {
    await app.click('Sign in', 'button')
    await app.see('Signing in')
    assert.ok(!await app.find('Wrong name or password'))
    near((await button()).y, y, 1, 'Sign in while waiting')
  } finally { door.open() }
  await app.see('Movies', { role: 'button' })
})
scenario('APP-4 a server that cannot be reached can be tried again', async () => {
  await app.fill('Name', USER); await app.fill('Password', PASS); door.cut()
  await app.click('Sign in', 'button'); await app.see("Can't reach the server"); await app.check()
  door.mend(); await app.click('Try again', 'button'); await app.see('Movies', { role: 'button' })
})
scenario('APP-2861 APP-2862 what comes or goes at the server shows on the open page', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'news-')), add = n => { const d = join(dir, `${n} (2004)`); mkdirSync(d); copyFileSync(join(MEDIA, 'movies', 'Red Tide (2019)', 'Red Tide (2019).mp4'), join(d, `${n} (2004).mp4`)) }, look = () => api.post('/Library/Refresh'); add('First Wave')
  assert.equal((await addLibrary(api, 'News', 'movies', dir)).status, 204)
  try {
    const known = n => async () => (await api.items(`recursive=true&searchTerm=${n}`)).Items.some(i => i.RunTimeTicks > 0); await scan(api, 'the first film', known('First Wave'))
    door.lines = 0; await home(); await library('News'); await app.see('First Wave', { role: 'button' }); await until('the socket', () => door.lines, 5000)
    add('Second Wave'); await look(); await app.see('Second Wave', { role: 'button', ms: SLOW })
    rmSync(join(dir, 'First Wave (2004)'), { recursive: true }); await look(); await app.gone('First Wave', SLOW)
    // The line breaks, and something comes meanwhile.
    const n = door.lines; door.lost = true; door.line.destroy(); add('Third Wave'); await scan(api, 'the third film', known('Third Wave')); door.lost = false; await until('the socket again', () => door.lines > n, 15000); await app.see('Third Wave', { role: 'button', ms: SLOW })
    // In random order each answer is another one, and would shuffle the films under somebody who did nothing.
    await app.click('Sort: Name', 'button'); await app.click('Random', 'button'); await until('a random list', () => door.log.some(l => /sortBy=Random/.test(l)), 5000); const lists = () => door.log.filter(l => /sortBy=Random/.test(l)).length; await sleep(500); const had = lists() // sleep: a second question
    add('Last Wave'); await look(); await scan(api, 'the last film', known('Last Wave')); await sleep(SLOW - 3000); assert.equal(lists(), had); assert.equal(await app.find('Last Wave'), undefined) // sleep: it would come within this
    await app.click('Name', 'button'); await app.see('Last Wave', { role: 'button' })
    // Whoever signs out hears nothing any more.
    const line = door.line; await app.click('Back', 'button'); await out(); await until('it to end', () => line.destroyed, 5000)
    // Something comes before the socket could be opened for the first time.
    door.mute = true; await home(); await library('News'); await app.see('Third Wave', { role: 'button' }); add('Fourth Wave'); await look(); await scan(api, 'the fourth film', known('Fourth Wave')); assert.equal(await app.find('Fourth Wave'), undefined)
    door.mute = false; await app.see('Fourth Wave', { role: 'button', ms: SLOW + 10000 })
  } finally { await api.del('/Library/VirtualFolders?name=News'); rmSync(dir, { recursive: true, force: true }) }
}, 240000)
scenario('APP-2863 what is watched on another device shows on the open page', async () => {
  door.lines = 0; await home(); await until('the socket', () => door.lines, 5000); await sleep(1500) // sleep: until home has all its lists
  const { Id } = await movie('Long Drift'), asked = n => door.log.slice(n).filter(l => !/Images/.test(l))
  // Home gets what there is to go on with, and loses it.
  assert.equal(await app.find('Resume Long Drift'), undefined); await api.watchTo(Id, 60); await app.see('Resume Long Drift', { role: 'button', ms: 15000 }); await api.watched(Id, true); await app.gone('Resume Long Drift', 25000)
  // A film's page needs to ask nothing.
  await film('Long Drift'); await app.see('Mark unwatched', { role: 'button' }); await sleep(1000); const n = door.log.length // sleep: until the page has all it asks for
  await api.watched(Id, false); await app.see('Mark watched', { role: 'button', ms: 5000 }); await api.favourite(Id, true); await app.see('Unfavourite', { role: 'button', ms: 5000 }); await api.watchTo(Id, 60); await app.see('Resume from 1:00', { role: 'button', ms: 5000 }); assert.deepEqual(asked(n), [])
  // What is pressed here stays as it was pressed, though the server tells of that too.
  await app.click('Unfavourite', 'button'); await app.click('Favourite', 'button'); await app.click('Unfavourite', 'button'); await sleep(1500); await app.see('Favourite', { role: 'button' }) // sleep: every answer and what the server tells
})
scenario('APP-2860 a page goes on by itself when the server is back', async () => {
  await home(); door.cut(); await app.click('Movies', 'button'); await app.see("Can't reach the server")
  const goes = async words => { door.mend(); await app.see('Red Tide', { role: 'button' }); await until('the note to go', async () => !await app.find(words) && !await app.find('Try again'), 5000) }
  await goes("Can't reach the server"); await app.click('Back', 'button'); await app.see('Movies', { role: 'button' })
  // With a proxy in front, somebody answers, but not the server.
  door.lost = true; await app.click('Movies', 'button'); await app.see('Server error (502)'); await goes('Server error (502)')
})
scenario('APP-5 the client remembers you', async () => {
  await home()
  // Chromium writes localStorage asynchronously. Keep the browser alive while the app tab closes.
  const storage = join(person.home, 'profile/Default/Local Storage/leveldb')
  if (CLIENT === 'web' && existsSync(storage)) {
    await app.ctx.newPage()
    const start = Date.now()
    await app.page.close()
    await until('Chromium to write the sign-in to disk', () => readdirSync(storage).some(file =>
      file.endsWith('.log') && readFileSync(join(storage, file)).includes('peebee.saved')), 10000, 20)
    console.log(`APP-5 Chromium sign-in on disk after ${Date.now() - start} ms`)
  }
  app = await person.reopen()
  await app.see('Movies', { role: 'button' }); assert.equal(await app.find('Password'), undefined)
})
scenario('APP-6 signing out is complete', async () => {
  await home(); const used = [...door.log]; await out(); await app.see('Sign in', { role: 'button' })
  await until('the server to be told', () => door.log.slice(used.length).some(l => /^POST \/Sessions\/Logout/i.test(l)), 5000)
  app = await person.reopen(); await app.see('Sign in', { role: 'button' })
})
scenario('APP-7 an ended sign-in asks you to sign in again', async () => {
  const pass = 'Guppy-Pass', made = await api.post('/Users/New', { Name: 'guppy', Password: pass }); assert.equal(made.status, 200)
  try {
    await signIn('guppy', pass); await app.see('Movies', { role: 'button' })
  } finally { await api.del(`/Users/${made.json.Id}`) }
  await app.click('Movies', 'button'); await app.see('Please sign in again'); await app.see('Sign in', { role: 'button' })
})

scenario('APP-8 Peebee has its icon', async () => {
  const { kind, icons } = await app.icons()
  for (const { type, bytes } of icons) {
    if (type === 'image/png') assert.equal(bytes.subarray(1, 4).toString(), 'PNG'); else { assert.equal(type, 'image/svg+xml'); assert.match(bytes.toString(), /^<svg [^]*<\/svg>\s*$/) }
  }
  assert.deepEqual(kind, CLIENT === 'web' ? ['icon', 'icon', 'apple-touch-icon'] : ['menu', 'window'])
})

// --- finding the server -----------------------------------------------------------------------
if (CLIENT === 'native') {
  const PLACES = Array.from({ length: 10 }, (_, n) => 8096 + n), open = []
  const free = async () => { for (const p of PLACES) if (!await new Promise(r => { const s = createTcp(); s.on('error', () => r(false)); s.listen(p, '127.0.0.1', () => s.close(() => r(true))) })) return false; return true }
  /// The real server at one of the places, and another that only says who it is and notes what it hears.
  const at = async port => { const d = await Door.open(server.url, port); open.push(d); return d }
  const other = async (port, name = 'den') => { const s = createServer((q, r) => { s.heard.push({ url: q.url, headers: JSON.stringify(q.headers) }); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ Id: 'b'.repeat(32), ServerName: name, Version: '12.4.0', ProductName: 'Jellyfin Server' })) }); s.heard = []; await new Promise(r => s.listen(port, '127.0.0.1', r)); const it = { heard: s.heard, close: () => { s.closeAllConnections(); return new Promise(r => s.close(r)) } }; open.push(it); return it }
  const shut = async d => { open.splice(open.indexOf(d), 1); await d.close() }
  // They need the ports for themselves.
  const alone = f => async () => {
    if (!await free()) {
      if (process.env.GITHUB_ACTIONS === 'true') throw Error('server discovery needs ports 8096–8105')
      return console.log('# left out: a server is running here')
    }
    try { await f() } finally { for (const d of open.splice(0)) await d.close() }
  }

  scenario('APP-4790 no Vulkan driver', async () => {
    const none = { VK_ICD_FILENAMES: '/nowhere', VK_DRIVER_FILES: '/nowhere' }, r = spawnSync(process.env.PEEBEE_CLIENT ?? process.env.PEEBEE_NATIVE ?? new URL('../build/peebee-client', import.meta.url).pathname, [], { env: { ...app.env, ...none }, encoding: 'utf8', timeout: 10000 })
    assert.deepEqual([r.status, r.signal], [1, null], r.stderr); assert.match(r.stderr, /^ui wgpu: there is no Vulkan driver$/m); assert.match(r.stderr, /It needs a display and a Vulkan driver/)
  })
  scenario('APP-4970 the menu starts it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'menu-')), bin = join(home, '.local/bin'), said = join(home, 'said'), build = new URL('../build/', import.meta.url).pathname; mkdirSync(bin, { recursive: true }); mkdirSync(join(home, 'tools'))
    symlinkSync(process.env.PEEBEE_CLIENT ?? process.env.PEEBEE_NATIVE ?? join(build, 'peebee-client'), join(bin, 'peebee-client')); writeFileSync(join(home, 'tools/notify-send'), `#!/bin/sh\nprintf '%s\\n' "$@" >'${said}'\n`, { mode: 0o755 })
    const start = more => execFileSync('gio', ['launch', join(build, 'share/applications/peebee.desktop')], { env: { ...app.env, HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data'), PATH: `/usr/bin:/bin:${join(home, 'tools')}`, ...more }, stdio: 'ignore', timeout: 5000 })
    const windows = () => { try { return execFileSync('xdotool', ['search', '--onlyvisible', '--class', '^Peebee-client$'], { env: app.env, encoding: 'utf8' }).trim().split('\n') } catch { return [] } }, before = windows()
    let pid; try {
      start({}); let win; await until('its window', () => win = windows().find(w => !before.includes(w)), 5000); pid = +execFileSync('xdotool', ['getwindowpid', win], { env: app.env, encoding: 'utf8' })
      process.kill(pid, 'SIGTERM'); await until('it is closed', () => !windows().includes(win), 5000); pid = 0; assert.ok(!existsSync(said), 'closing is no fault')
      start({ VK_ICD_FILENAMES: '/nowhere', VK_DRIVER_FILES: '/nowhere' }); await until('it says so', () => existsSync(said) && readFileSync(said, 'utf8').endsWith('why.\n'), 5000); assert.match(readFileSync(said, 'utf8'), /^Peebee\n.*Start ~\/.local\/bin\/peebee-client in a terminal/)
    } finally { if (pid) process.kill(pid); app.x11('windowfocus', app.win); rmSync(home, { recursive: true, force: true }) }
  })
  const switcher = async () => { await settings(); await app.click('Switch server', 'button'); await app.see('Choose a server', { role: 'heading' }) }
  const savedAction = async (url, remove = false) => until('the server at ' + url, async () =>
    (await app.buttons()).find(b => b.endsWith(url.replace(/^http:\/\//, '')) && b.startsWith('Remove ') === remove), 5000)
  const backArrow = async () => {
    const b = await app.see('Back', { role: 'button' })
    assert.ok(b.x >= 0 && b.x < 48 && b.y >= 0 && b.y < 48 && b.w >= 40 && b.h >= 40)
    // Check the arrow itself, not just its accessible name and hit box.
    app.x11('mousemove', 1918, 1078)
    const image = join(person.home, 'back.png')
    await app.screenshot(image)
    const x = Math.round(b.x + b.w / 2), y = Math.round(b.y + b.h / 2)
    const ink = execFileSync('ffmpeg', ['-v', 'error', '-i', image, '-vf', `crop=24:24:${x - 12}:${y - 12}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
    assert.ok(ink.filter(n => n > 155).length > 24, 'the arrow is visible')
    await app.click('Back', 'button'); await app.see('Choose a server', { role: 'heading' })
  }
  scenario('APP-6073 no saved servers and the way back', async () => {
    await app.close(); person.url = ''; app = await person.open()
    await app.see('Choose a server', { role: 'heading' })
    const { width, height } = await app.size(), add = await app.see('Add server', { role: 'button' })
    near(add.x + add.w / 2, width / 2, 1, 'Add server centered')
    assert.ok(add.h >= 44 && add.y >= height / 4 && add.y + add.h <= 3 * height / 4, JSON.stringify(add))
    assert.equal(await app.find('Server', 'textbox'), undefined); assert.equal(await app.find('Saved servers'), undefined)
    await app.click('Add server', 'button'); await ready('Server'); await backArrow()
    await app.click('Add server', 'button'); await ready('Server'); await app.key('escape')
    await app.see('Add server', { role: 'button' })
  })
  scenario('APP-6070 APP-6072 one saved server and an upgrade', async () => {
    await home()
    const file = join(person.home, 'config/peebee/session.json')
    await app.close()
    const text = readFileSync(file, 'utf8'), { server, token, user, name, admin, id } = JSON.parse(text)
    assert.equal(statSync(file).mode & 0o077, 0); assert.ok(token && id && !text.includes(PASS))
    writeFileSync(file, JSON.stringify({ server, token, user, name, admin, id }))
    app = await person.open(); await app.see('Movies', { role: 'button' })
    await out(); await ready('Password')
    assert.equal((await app.find('Name', 'textbox')).value, USER); assert.equal(await app.find('Server', 'textbox'), undefined)
    app = await person.reopen(); await ready('Password')
    assert.equal((await app.find('Name', 'textbox')).value, USER)
    const info = await (await fetch(door.url + '/System/Info/Public')).json()
    await app.see(info.ServerName); assert.ok(!readFileSync(file, 'utf8').includes(token))
    await backArrow(); await app.click(await savedAction(door.url), 'button'); await ready('Password')
    // Coming back after a mistake must not eat the first letter while waiting for another event.
    await app.type('wrong'); await app.key('enter'); await app.see('Wrong name or password'); await ready('Password')
    await backArrow(); await app.click(await savedAction(door.url), 'button'); await ready('Password')
    await app.type(PASS); await app.key('enter'); await app.see('Movies', { role: 'button' })
    await out(); await ready('Password')
    await app.key('escape'); await app.see('Saved servers'); await app.see('Add server', { role: 'button' })
    await app.close(); writeFileSync(file, '{'); person.url = ''
    app = await person.open(); await app.see('Add server', { role: 'button' })
    await app.click('Add server', 'button'); await app.see('Server', { role: 'textbox' })
  })
  scenario('APP-6071 switch and forget one server at a time', async () => {
    const second = await readyServer()
    let d = await Door.open(second.server.url)
    try {
      await home(); await switcher(); await app.click('Add server', 'button')
      await app.fill('Server', d.url); await signIn(); await app.see('Movies', { role: 'button' })
      await switcher()
      const start = door.log.length
      await app.click(await savedAction(door.url), 'button'); await app.see('Movies', { role: 'button' })
      // The app may show what it knew at once, but it asks who the server is before anything else.
      const asked = l => door.log.slice(start).findIndex(l); await until('a fresh list', () => asked(l => l.startsWith('GET /UserViews?')) >= 0, 5000)
      const who = asked(l => l === 'GET /System/Info/Public'); assert.ok(who >= 0 && who < asked(l => l.startsWith('GET /UserViews?')))
      assert.ok(!door.log.slice(start).some(l => /Authenticate|Logout/.test(l)))
      assert.ok(!d.log.some(l => /Logout/.test(l)))
      d.cut(); await switcher(); await app.see('Can’t reach this server'); await savedAction(d.url)
      // The first server takes the second one's place. It must hear nothing except the public question.
      const port = Number(new URL(d.url).port)
      await d.close()
      d = await Door.open(server.url, port)
      await app.click(await savedAction(d.url), 'button'); await app.see('Server identity changed')
      assert.ok(d.log.length && d.log.every(q => q === 'GET /System/Info/Public')); assert.ok(!d.identified)
      await d.close(); d = await Door.open(second.server.url, port)
      await app.click('Try again', 'button'); await app.see('Movies', { role: 'button' })
      // The last server still opens directly after signing out, with another one saved.
      await out(); await ready('Password'); app = await person.reopen(); await ready('Password')
      await app.see(d.url.slice(7)); assert.equal((await app.find('Name', 'textbox')).value, USER)
      await backArrow(); await savedAction(door.url); await app.click(await savedAction(d.url), 'button')
      await ready('Password'); await signIn(); await app.see('Movies', { role: 'button' })
      await switcher(); await app.click(await savedAction(door.url, true), 'button')
      await app.click('Remove server', 'button'); await until('the removed server to disappear', async () => !(await app.buttons()).some(b => b.includes(door.url.slice(7))))
      await until('the removed server to learn of the sign-out', () => door.log.slice(start).some(l => /Sessions\/Logout/.test(l)), 5000)
      app = await person.reopen(); await app.see('Movies', { role: 'button' })
      await switcher(); await savedAction(d.url); assert.ok(!(await app.buttons()).some(b => b.includes(door.url.slice(7))))
    } finally { await d.close(); await second.server.close() }
  }, 90000)
  scenario('APP-6071 APP-6 a server with a new address, and signing out right after it was away', async () => {
    const d = await Door.open(server.url)
    try {
      // It is saved at its old address too, with the same name and ID.
      const { ServerName } = await (await fetch(server.url + '/System/Info/Public')).json()
      await home(); await switcher(); await until('its name', async () => (await savedAction(door.url)).startsWith(ServerName), 5000); await app.click('Add server', 'button')
      await app.fill('Server', d.url); await home(); await library('Movies')
      app = await person.reopen(); await library('Movies'); await app.see('Red Tide', { role: 'button' }); await app.click('Back', 'button')
      // The app doesn't know yet that the server is back, and ends the sign-in all the same.
      d.cut(); await app.click('Movies', 'button'); await app.see("Can't reach the server"); d.mend(); const from = d.log.length; await app.click('Back', 'button'); await out()
      await until('the server to be told', () => d.log.slice(from).some(l => /^POST \/Sessions\/Logout/i.test(l)), 5000)
    } finally { await d.close() }
  })
  scenario('APP-6078 saved servers fit a small window', async () => {
    await home(); await settings(); await app.click('Switch server', 'button')
    await app.see('Saved servers')
    const address = door.url.slice(7)
    // It goes by its address until it has said its name.
    const chosen = await until('this server by its name', async () => (await app.buttons()).find(n => n.includes(address) && !n.startsWith('Remove') && !n.startsWith(address.split(':')[0])))
    const remove = await until('a separate remove action', async () => (await app.buttons()).find(n => n.startsWith('Remove') && n.includes(address)))
    await app.resize(480, 640)
    const server = await app.see(chosen, { role: 'button' }), button = await app.see(remove, { role: 'button' })
    for (const b of [server, button, await app.see('Add server', { role: 'button' })]) assert.ok(b.x >= 0 && b.x + b.w <= 480 && b.y >= 0 && b.y + b.h <= 640, b.name)
    assert.ok(server.x + server.w <= button.x || server.y + server.h <= button.y)
    await app.click(remove, 'button'); await app.see('Remove server', { role: 'button' })
    await app.click('Cancel', 'button'); await app.see(chosen, { role: 'button' })
    await app.click(chosen, 'button'); await app.see('Movies', { role: 'button' })
  })
  scenario('APP-1540 a server is found without its port', alone(async () => {
    // One that takes connections and never says a word keeps nobody waiting.
    const mute = createTcp(c => { c.on('error', () => {}); c.resume() }), ends = new Set(); mute.on('connection', c => ends.add(c)); await new Promise(r => mute.listen(8097, '127.0.0.1', r))
    try {
      await app.fill('Name', USER)
      for (const port of [8096, 8101, 8105]) {
        const d = await at(port); await app.fill('Server', 'localhost'); await app.gone('Wrong name or password', 2000)
        await app.fill('Password', 'wrong'); const from = Date.now(); await app.click('Sign in', 'button'); await app.see('Wrong name or password'); assert.ok(Date.now() - from < 4000, `${Date.now() - from} ms`)
        assert.equal((await app.find('Server', 'textbox')).value, `http://localhost:${port}`); await shut(d)
      }
    } finally { for (const c of ends) c.destroy(); await new Promise(r => mute.close(r)) }
    await app.fill('Server', 'localhost'); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see("Can't reach the server")
    await at(8099); await app.click('Try again', 'button'); await app.see('Movies', { role: 'button' })
  }))
  scenario('APP-1541 several servers to choose from', alone(async () => {
    const den = await other(8096), d = await at(8098); await app.fill('Server', 'localhost'); await signIn(); await app.see('Choose a server')
    const name = 'Jellyfin 12.4.0, localhost:8096', mine = await until('both', async () => { const all = await app.buttons(); return all.some(b => b.endsWith(name)) && all.find(b => b.endsWith('localhost:8098')) }, 5000)
    assert.ok(![...d.log, ...den.heard.map(h => h.url)].some(l => /Authenticate/i.test(l)), 'the name went out before anyone chose')
    // In a small window, one after the other.
    await app.resize(480, 480); await until('only one', async () => (await app.buttons()).filter(b => b.includes('localhost:')).length === 1); await app.click('More servers', 'button'); await app.see(mine, { role: 'button' }); await app.click(mine, 'button'); await app.see('Movies', { role: 'button' }); assert.ok(den.heard.every(h => h.url === '/System/Info/Public' && !/authorization|MediaBrowser/i.test(h.headers)))
  }))
  scenario('APP-1542 a port that was typed is meant', alone(async () => {
    const d = await at(8098); await app.fill('Server', 'localhost:8103'); await signIn(); await app.see("Can't reach the server"); await sleep(500)
    assert.ok(await app.find('Sign in', 'button')); assert.ok(!d.log.some(l => /Authenticate/i.test(l)))
    await app.click((await app.buttons()).find(b => b.endsWith('localhost:8098')), 'button'); await app.see('Movies', { role: 'button' })
  }))
  scenario('APP-1543 servers near you', alone(async () => {
    await app.close(); const d = await at(8098), far = await other(0, 'attic'), port = await new Promise(r => { const s = createSocket('udp4'); s.on('error', () => r(null)); s.bind(7359, () => r(s)) })
    port?.on('message', (m, r) => { if (/who is JellyfinServer\?/i.test(m)) port.send(JSON.stringify({ Address: door.url, Id: 'x', Name: 'x' }), r.port, r.address) })
    try {
      // APP-6073. A reply can arrive just as the person is about to press Add server.
      const at = () => app.buttons().then(all => all.find(b => b.endsWith('localhost:8098')))
      d.hold(/System\/Info\/Public/); door.hold(/System\/Info\/Public/)
      person.url = ''; app = await person.open()
      const add = () => app.see('Add server', { role: 'button' })
      const { x, y, w, h } = await add()
      d.open(); door.open(); await until('the server here', at, 8000)
      assert.deepEqual(await add().then(b => [b.x, b.y, b.w, b.h]), [x, y, w, h])
      await app.clickAt(x + w / 2, y + h / 2); await ready('Server')
      await app.fill('Server', door.url); await until('the server here', at, 8000)
      await app.click(await at(), 'button'); await ready('Name')
      assert.equal((await app.find('Server', 'textbox')).value, 'http://localhost:8098'); await signIn(); await app.see('Movies', { role: 'button' })
      if (!port) return
      // The same server is saved, local and advertised on the network. It only appears once.
      await out(); await ready('Password'); await backArrow(); await app.see('Saved servers')
      const saved = await savedAction('http://localhost:8098', true)
      assert.ok(!(await app.buttons()).some(b => b.endsWith(door.url.slice(7))))
      // Forget it, so now only the network knows of it.
      await shut(d); await app.click(saved, 'button'); await app.click('Remove server', 'button')
      await app.see('Add server', { role: 'button' }); person.url = ''; app = await person.reopen()
      await until('the server on the network', async () => (await app.buttons()).some(b => b.endsWith(door.url.slice(7))), 8000)
    } finally { port?.close() }
  }))
  scenario('APP-1544 a server that moved is found again', alone(async () => {
    const d = await at(8096); await app.fill('Server', 'localhost'); await home(); await app.close(); await shut(d)
    const den = await other(8097), now = await at(8101)
    const reopen = async () => {
      app = await person.open(); await app.see('Movies', { role: 'button' })
      // Movies can come from disk before the server answers.
      await until('fresh libraries from the new address', () => now.log.some(l => l.startsWith('GET /UserViews?')), 5000)
    }
    await reopen(); assert.ok(den.heard.every(h => !/token|MediaBrowser/i.test(h.headers)))
    // It is remembered, and it can move while the client is open too.
    await app.close()
    assert.equal(JSON.parse(readFileSync(join(person.home, 'config/peebee/session.json'), 'utf8')).server, 'http://localhost:8101')
    now.log.length = 0; await reopen(); assert.equal(now.log[0], 'GET /System/Info/Public')
    await shut(now); await at(8104); await app.click('Movies', 'button'); await app.see('Red Tide', { role: 'button' })
  }))
  scenario('APP-1545 another server in its place gets no sign-in', alone(async () => {
    const d = await at(8096); await app.fill('Server', 'localhost'); await home(); await app.close(); await shut(d)
    const thief = await other(8096); app = await person.open(); await app.see('Server identity changed'); assert.ok(thief.heard.length)
    for (const h of thief.heard) { assert.equal(h.url, '/System/Info/Public'); assert.ok(!/authorization|token|MediaBrowser/i.test(h.headers) && !h.headers.includes(USER), h.headers) }
    await shut(thief); await at(8096); await app.click('Try again', 'button'); await app.see('Movies', { role: 'button' })
  }))
  scenario('APP-1546 HTTPS stays HTTPS', alone(async () => {
    const d = await at(8096); await app.fill('Server', 'localhost'); await home(); await app.close(); d.log.length = 0
    const f = join(person.home, 'config/peebee/session.json'), saved = JSON.parse(readFileSync(f, 'utf8')); writeFileSync(f, JSON.stringify({ ...saved, server: 'https://localhost:8096' }))
    app = await person.open(); await app.see("Can't reach the server"); assert.deepEqual(d.log, [])
  }))
}

// --- setting up a server ----------------------------------------------------------------------
/// One behaviour on a server that nobody has set up.
const unset = (title, fn) => test(`${title} [${CLIENT}]`, { timeout: 60000 }, async () => {
  const s = await Server.fresh(); person = new Person(s.url)
  try { app = await person.open(); if (CLIENT === 'native') { await app.fill('Name', 'x'); await app.click('Sign in', 'button') }; await app.see('Welcome to Peebee', { role: 'heading' }); await fn(s); await app.check() } catch (e) {
    const f = join(process.env.E2E_SHOTS ?? '/tmp', `${CLIENT}-${title.split(' ')[0]}.png`); await app?.screenshot(f).then(() => { e.message += `\n(screen: ${f})` }).catch(() => {}); throw e
  } finally { await person.leave(); person = app = null; await s.close() }
})
/// Makes the first account without the app. Jellyfin has nobody to name until it is asked who that is.
const account = async s => { await fetch(`${s.url}/Startup/User`); return (await fetch(`${s.url}/Startup/User`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"Name":"fin","Password":"Reef-Pass"}' })).status }
const create = async (name, pass, again = pass) => { await app.fill('Name', name); await app.fill('Password', pass); await app.fill('Confirm password', again); await app.click('Create account', 'button') }
const chooseKind = async kind => {
  await app.click(kind, 'button')
  // X11 can return from a click before the accessibility tree has published the next frame.
  await until('the library name to change', async () => (await app.find('Library name', 'textbox')).value !== 'Films', 2000)
  assert.equal((await app.find('Library name', 'textbox')).value, kind)
}
/// Goes down to a folder from the top, as a person would.
const walk = async path => {
  // With several drives, those come first.
  await until('the folders', async () => await app.find('Folder: /') ?? app.find('Everything on the server', 'button')); if (!await app.find('Folder: /')) await app.click('Everything on the server', 'button')
  await app.see('Folder: /'); let at = ''; for (const part of path.split('/').filter(Boolean)) { await app.fill('Find a folder', part); await until('the list to narrow', async () => (await app.find('Find a folder', 'textbox')).value === part); await app.click(part, 'button'); await app.see(`Folder: ${at += `/${part}`}`) }
}
unset('APP-40 APP-41 a new server welcomes its first person', async s => {
  assert.equal(await app.find('Sign in', 'button'), undefined)
  await app.see('Create an administrator account')
  // The Linux client already has the name used to reach the new server.
  await ready(CLIENT === 'native' ? 'Password' : 'Name')
  if (CLIENT === 'web') {
    await app.resize(320, 568)
    for (const name of ['Name', 'Password', 'Confirm password', 'Create account', 'Import from Jellyfin']) {
      const c = await app.see(name)
      assert.ok(c.x >= 0 && c.x + c.w <= 320 && c.y >= 0 && c.y + c.h <= 568, name)
    }
    await app.resize(568, 320)
    await app.touch([{ x: 68, y: 272 }, { x: 68, y: 50 }], 200)
    const link = await app.see('Import from Jellyfin', { role: 'button' })
    assert.ok(link.y >= 0 && link.y + link.h <= 320, 'a swipe brings the last action into reach')
    await app.resize(1280, 720)
    const go = await app.see('Create account', { role: 'button' })
    assert.ok(Math.abs(go.x + go.w / 2 - 640) <= 1, 'the account form is centered')
  }
  await create('fin', ''); await app.see('Choose a password'); await create('fin', 'Reef-Pass', 'Reef-Past'); await app.see("The passwords don't match")
  assert.equal((await app.find('Confirm password')).secret, true); assert.ok(!JSON.stringify(await app.controls()).includes('Reef-Pa'))
  assert.equal((await (await fetch(`${s.url}/System/Info/Public`)).json()).StartupWizardCompleted, false)
  await create('fin', 'Reef-Pass'); await app.see('Add a library', { role: 'heading' }); await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
  await app.see('Add a library in Settings.')
  app = await person.reopen(); await app.see('Home', { role: 'heading' })
  await out(); await app.see('Sign in', { role: 'button' }); assert.equal(await app.find('Create account'), undefined)
})
unset('APP-1070 someone who already uses Jellyfin is told how to move', async s => {
  await tabTo('Import from Jellyfin'); await app.key('enter'); await app.see('Import from Jellyfin', { role: 'heading' }); await app.see('peebee --jellyfin /var/lib/jellyfin')
  assert.match((await app.text()).join(' '), /Jellyfin’s data stays unchanged[.]/)
  await app.click('Check import', 'button'); await app.see('No import found'); await app.click('Back', 'button'); await app.see('Welcome to Peebee', { role: 'heading' }); await app.click('Import from Jellyfin', 'button')
  // It is set up now, as after a move.
  await account(s); await fetch(`${s.url}/Startup/Complete`, { method: 'POST' })
  await app.click('Check import', 'button'); await app.see('Use your Jellyfin name and password'); await app.fill('Name', 'fin'); await app.fill('Password', 'Reef-Pass'); await app.click('Sign in', 'button'); await app.see('Home', { role: 'heading' })
})
unset('APP-1240 a folder behind a closed one', async s => {
  // What is asked for a home folder that the server may not look into. This server may look everywhere, but there is no such one.
  const films = realpathSync(join(MEDIA, 'movies')); await create('fin', 'Reef-Pass'); await app.see('Add a library', { role: 'heading' })
  await until('the folders', async () => await app.find('Folder: /') ?? app.find('Everything on the server', 'button')); await app.fill('Find a folder', '/home/nobody-lives-here/Videos'); await app.click('Open /home/nobody-lives-here/Videos', 'button'); await app.see("Check the server’s access to this folder"); await until('the command', async () => (await app.text()).join(' ').includes('sudo setfacl -m u:peebee:x /home/nobody-lives-here'), 3000)
  const add = await app.find('Add library', 'button')
  assert.ok(!add || add.disabled, 'a path that could not be opened must not leave the previous folder ready to add')
  if (CLIENT === 'web') {
    const root = join(s.dir, 'folders')
    for (const dir of [root, join(root, 'row99')]) for (let n = 80; n <= 99; n++) mkdirSync(join(dir, 'row' + n), { recursive: true })
    await app.fill('Find a folder', root); await app.key('enter')
    const first = await app.see('row80', { role: 'button' })
    await app.page.mouse.move(first.x + 10, first.y + 10); await app.page.mouse.wheel(0, 1600)
    await app.click('row99', 'button'); await app.see('row80', { role: 'button' })
  }
  await app.fill('Find a folder', films); await app.see(`Open ${films}`, { role: 'button' }); await app.key('enter'); await app.see(`Folder: ${films}`); assert.ok(!(await app.text()).join(' ').includes('setfacl')); await app.click('Add library', 'button'); await app.see('Red Tide', { role: 'button', ms: 20000 })
})
unset('APP-1230 setting up goes on from where it stopped', async s => {
  assert.equal(await account(s), 204)
  await create('fin', 'Reef-Pass'); await app.see('Add a library', { role: 'heading' })
})
unset('APP-1230 someone else made the account', async s => {
  assert.equal(await account(s), 204)
  await create('ann', 'Other-Pass'); await app.see('Wrong name or password'); await app.see('Sign in', { role: 'button' })
})
scenario('APP-5320 Home begins with what there is to watch', async () => {
  // Whether faults can be reported is known a little later. Nobody may press the wrong button because of it.
  door.hold(/\/Peebee\/Report$/); await home()
  const before = await app.see('Settings', { role: 'button' }), search = await app.see('Search', { role: 'textbox' })
  door.open(); await app.see(FEEDBACK, { role: 'button' })
  assert.equal((await app.see('Settings', { role: 'button' })).x, before.x)
  const box = c => [c.x, c.y, c.w, c.h]
  assert.deepEqual(box(await app.see('Search', { role: 'textbox' })), box(search))
  near(search.x + search.w / 2, (await app.size()).width / 2, 1, 'centered search')
  for (const n of ['Users', 'Add library', 'Plugins', 'Change password', 'Sign out']) assert.equal(await app.find(n, 'button'), undefined, n)
  await settings(); for (const n of ['Users', 'Add library', 'Plugins', 'Change password', 'Sign out']) await app.see(n, { role: 'button' }); await app.see(USER)
  for (const name of ['Account', 'Server']) await app.see(name, { role: 'heading' })
  if (CLIENT === 'web') await app.resize(360, 640)
  await app.click(FEEDBACK, 'button'); await feedbackForm(); await app.click('Cancel', 'button')
  if (CLIENT === 'web') await app.resize(1280, 720)
  await scrollToEnd('Audio language'); await app.click('Audio language', 'button'); await app.see('Audio language', { role: 'heading' })
  await scrollToEnd('Turkish'); await app.click('Back', 'button')
  await scrollToEnd('Subtitle language'); await app.click('Subtitle language', 'button')
  assert.ok((await app.see('Off', { role: 'button' })).y > 0)
  await app.click('Back', 'button')
  await tabTo('Skip interval'); await app.key('enter'); await app.see('Skip interval', { role: 'heading' })
  await app.key('escape')
  await until('focus back on the setting', async () => (await focused())?.name === 'Skip interval', 3000)
  await app.key('enter'); await tabTo('15 seconds'); await app.key('enter')
  await until('focus back after a choice', async () => (await focused())?.name === 'Skip interval', 3000)
  await app.key('home')
  await until('the first setting in view', async () => (await app.find('Change password', 'button'))?.y > 0, 3000)
  // Back leads through it, and not past it.
  await app.click('Users', 'button'); await app.see('Users', { role: 'heading' }); await app.click('Back', 'button'); await app.see('Settings', { role: 'heading' }); await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
})
scenario('APP-711 changing my password keeps only this device signed in', async () => {
  const made = (await api.post('/Users/New', { Name: 'lily', Password: 'Lily-Pass' })).json
  try {
    const other = await api.as('tablet', 'lily', 'Lily-Pass')
    await signIn('lily', 'Lily-Pass'); await settings(); await app.see('Account', { role: 'heading' }); assert.equal(await app.find('Server', 'heading'), undefined); await app.click('Change password', 'button')
    await app.fill('Current password', 'Lily-Pass'); await app.fill('New password', 'River-Pass'); await app.fill('Confirm new password', 'different')
    for (const box of ['Current password', 'New password', 'Confirm new password']) assert.equal((await app.find(box)).secret, true)
    assert.doesNotMatch(JSON.stringify(await app.controls()), /Lily-Pass|River-Pass|different/)
    await app.click('Save password', 'button'); await app.see("The passwords don't match")
    await app.fill('Confirm new password', 'River-Pass'); await app.click('Save password', 'button'); await app.see('Password changed')
    assert.equal((await other.get('/Users/Me')).status, 401)
    await app.click('Done', 'button'); await app.click('Back', 'button'); await app.click('Movies', 'button'); await app.see('Red Tide', { role: 'button' })
    await api.as('tablet', 'lily', 'River-Pass')
  } finally { await api.del(`/Users/${made.Id}`) }
})
scenario('APP-712 resetting someone else’s password signs them out', async () => {
  const made = (await api.post('/Users/New', { Name: 'pond', Password: 'Pond-Pass' })).json
  try {
    const viewer = await api.as('tv', 'pond', 'Pond-Pass')
    await home(); await settings(); await app.click('Users', 'button'); await app.click(USER, 'button'); await app.see(USER, { role: 'heading' })
    assert.equal(await app.find('Reset password', 'button'), undefined)
    await app.click('Back', 'button'); await app.click('pond', 'button'); await app.click('Reset password', 'button')
    await app.fill('New password', 'Lake-Pass'); assert.equal(await app.find('Current password'), undefined)
    await app.fill('Confirm new password', 'Lake-Pass'); await app.click('Save password', 'button'); await app.see('Password changed')
    assert.equal((await viewer.get('/Users/Me')).status, 401)
    await app.click('Done', 'button'); await app.see('pond', { role: 'heading' })
    await api.as('tv', 'pond', 'Lake-Pass')
  } finally { await api.del(`/Users/${made.Id}`) }
})
unset('APP-42 APP-43 the first library', async s => {
  await create('fin', 'Reef-Pass'); await app.see('Add a library', { role: 'heading' })
  if (CLIENT === 'web') {
    await app.resize(568, 320); await app.fill('Find a folder', '/films')
    const field = await app.see('Find a folder', { role: 'textbox' }), open = await app.see('Open /films', { role: 'button' })
    assert.ok(open.x >= field.x + field.w && open.x + open.w <= 568 && open.y + open.h <= 320, 'the folders fit beside the fields')
    await app.key('home'); await app.key('end'); await app.type('2')
    await app.see('Open /films2', { role: 'button' })
    await app.key('ctrl+a'); await app.key('Backspace'); await app.resize(1280, 720)
  }
  await walk(`${MEDIA}/movies`); await app.see(`Folder: ${MEDIA}/movies`)
  await app.click('Up', 'button'); await app.see(`Folder: ${MEDIA}`); await app.click('shows', 'button'); await app.see(`Folder: ${MEDIA}/shows`); await app.click('Up', 'button'); await app.click('movies', 'button')
  assert.equal((await app.find('Library name', 'textbox')).value, 'Films'); await app.click('Add library', 'button')
  await app.see('Home', { role: 'heading' }); await app.see('Red Tide', { role: 'button', ms: 20000 }); await app.see('Films', { role: 'button' })
  await settings(); await app.click('Add library', 'button')
  await app.fill('Find a folder', MEDIA); await app.see(`Open ${MEDIA}`, { role: 'button' })
  await tabTo('Back'); await app.key('enter'); await app.see('Settings', { role: 'heading' })
  await app.click('Add library', 'button'); await chooseKind('Shows')
  await walk(`${MEDIA}/shows`); await app.click('Add library', 'button'); await app.see('Home', { role: 'heading', ms: 20000 }); await app.see('Shows', { role: 'button', ms: 20000 }); await app.click('Shows', 'button'); await app.see('Fin Tales', { role: 'button' })
})
scenario('APP-710 APP-10 an administrator adds someone and chooses their libraries', async () => {
  await home(); await settings(); await app.click('Users', 'button'); await app.see(USER, { role: 'button' })
  await app.click('Add user', 'button')
  await create('guppy', 'Guppy-Pass', 'wrong'); await app.see("The passwords don't match")
  for (const box of ['Password', 'Confirm password']) assert.equal((await app.find(box, 'textbox')).secret, true)
  assert.ok(!JSON.stringify(await app.controls()).includes('Guppy-Pass'))
  await create(USER, 'Guppy-Pass'); await app.see('Choose another name')
  await create('guppy', 'Guppy-Pass'); await app.see('guppy', { role: 'heading' })
  const made = (await api.get('/Users')).json.find(u => u.Name === 'guppy')
  try {
    assert.equal(made.Policy.IsAdministrator, false)
    await app.click('All libraries'); await app.click('Shows')
    await until('only Shows', async () => { const p = (await api.get(`/Users/${made.Id}`)).json.Policy; return !p.EnableAllFolders && p.EnabledFolders.length === 1 })
    await app.click('Back', 'button'); await app.see('guppy', { role: 'button' }); await app.click('Back', 'button')
    await out(); await signIn('guppy', 'Guppy-Pass'); await app.see('Shows', { role: 'button' })
    assert.equal(await app.find('Movies', 'button'), undefined); await settings(); await app.see('Sign out', { role: 'button' }); assert.equal(await app.find('Users', 'button'), undefined)
    // With every library off, distinguish waiting for the answer from having nothing to show.
    await out()
    await api.post(`/Users/${made.Id}/Policy`, { ...made.Policy, EnableAllFolders: false, EnabledFolders: [] })
    door.hold(/^\/UserViews/); await signIn('guppy', 'Guppy-Pass')
    await until('the request for libraries', () => door.queue.length === 1, 5000)
    await app.see('Loading libraries…'); assert.equal(await app.find('No libraries available'), undefined)
    door.open(); await app.see('No libraries available'); assert.equal(await app.find('Loading libraries…'), undefined)
    await app.see('Ask the server administrator for access.')
    await app.fill('Search', 'Blue Reef'); await app.see('Nothing found'); assert.equal(await app.find('No libraries available'), undefined)
  } finally { await api.del(`/Users/${made.Id}`) }
})
scenario('APP-713 only a confirmed removal signs someone out', async () => {
  const made = (await api.post('/Users/New', { Name: 'sprat', Password: 'Sprat-Pass' })).json
  const path = `/Users/${made.Id}`, at = door.log.length
  try {
    const viewer = await api.as('sprat-tv', 'sprat', 'Sprat-Pass')
    await home(); await settings(); await app.click('Users', 'button'); await app.click(USER, 'button'); await app.see(USER, { role: 'heading' })
    assert.equal(await app.find('Remove user', 'button'), undefined)
    await app.click('Back', 'button'); await app.click('sprat', 'button'); await app.click('Remove user', 'button')
    await app.see('Remove sprat?'); assert.match((await app.text()).join(' '), /permanently deletes their history and lists[.] Media files are kept[.]/); await app.click('Cancel', 'button'); await app.see('Remove user', { role: 'button' })
    assert.equal((await viewer.get('/Users/Me')).status, 200)
    assert.ok(!door.log.slice(at).some(x => x.startsWith('DELETE ')))
    await app.click('Remove user', 'button'); await app.click('Remove account', 'button')
    await app.see('Users', { role: 'heading' }); await app.see(USER, { role: 'button' })
    assert.equal(await app.find('sprat', 'button'), undefined)
    assert.deepEqual(door.log.slice(at).filter(x => x.startsWith('DELETE ')), [`DELETE ${path}`])
    assert.equal((await viewer.get('/Users/Me')).status, 401)
    assert.ok(!(await api.get('/Users')).json.some(u => u.Id === made.Id))
  } finally { if ((await api.get(path)).status === 200) await api.del(path) }
})
scenario('APP-44 only administrators add libraries', async () => {
  await home(); await settings(); await app.see('Add library', { role: 'button' }); await out(); await app.see('Sign in', { role: 'button' })
  const made = await api.post('/Users/New', { Name: 'minnow', Password: 'Minnow-Pass' })
  try { await signIn('minnow', 'Minnow-Pass'); await app.see('Movies', { role: 'button' }); await settings(); await app.see('Sign out', { role: 'button' }); assert.equal(await app.find('Add library'), undefined) } finally { await api.del(`/Users/${made.json.Id}`) }
})
scenario('APP-1310 installed plugins and what they may do', async () => {
  const open = async () => { await app.click('Plugins', 'button'); await app.see('Plugins', { role: 'heading' }) }
  await home(); await settings(); await open()
  // The reference has its own plugins. Leave them as they are.
  if (TARGET === 'jellyfin') { await app.see((await api.get('/Plugins')).json[0].Name); return }
  await app.see('No plugins installed'); await app.click('Back', 'button')
  const folder = join(server.dir, 'plugins', 'bells')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'plugin.toml'), 'name = "Bells"\nversion = "1.0"\napi = 1\nwants = ["film.finished"]\n[needs]\nread = ["watched"]\nweb = ["notify.example"]\n')
  writeFileSync(join(folder, 'main.lua'), '')
  try {
    const state = async () => (await api.get('/Plugins')).json.find(p => p.Name === 'Bells').Status
    await open(); await app.see('Bells'); await app.see('Enable Bells', { role: 'button' })
    assert.match((await app.text()).join(' '), /hears who watches what.*talks to notify\.example/); assert.equal(await state(), 'Disabled')
    await app.click('Enable Bells', 'button'); await app.see('Disable Bells', { role: 'button' }); assert.equal(await state(), 'Active')
    door.loses = /\/Disable$/i
    await app.click('Disable Bells', 'button'); await app.see("Couldn't change the plugin"); door.mend()
    await app.see('Disable Bells', { role: 'button' }); assert.equal(await state(), 'Active')
    // This time the change goes through and only its answer is lost. Show what was saved, without replaying it.
    door.dropReply = /\/Disable$/i
    await app.click('Disable Bells', 'button'); await app.see('Enable Bells', { role: 'button' }); assert.equal(await state(), 'Disabled')
    assert.equal(door.log.filter(s => /POST .*\/Disable$/i.test(s)).length, 1); assert.equal(await app.find("Couldn't change the plugin"), undefined)
  } finally { rmSync(folder, { recursive: true, force: true }); rmSync(folder + '.json', { force: true }) }
})
scenario('APP-792 APP-1240 APP-42 add a music library from Home', async () => {
  const path = join(MEDIA, 'music')
  await home()
  if (await app.find('Settings', 'button')) await app.click('Settings', 'button')
  // A server can take a while to say which folders it has. Nobody waits for that with typing.
  door.hold(/Environment\/(Drives|DirectoryContents)/i); await app.click('Add library', 'button')
  await chooseKind('Music')
  await app.fill('Library name', 'Records')
  await app.fill('Find a folder', path)
  await until('the folder field to contain the path', async () => (await app.find('Find a folder', 'textbox')).value === path, 5000)
  door.open(); await sleep(600) // sleep: long enough for the folders to come and take it away
  assert.equal((await app.find('Find a folder', 'textbox')).value, path, 'what was typed is still there')
  if (await app.find(`Open ${path}`, 'button')) {
    await app.click(`Open ${path}`, 'button')
    await app.see(`Folder: ${path}`)
  } else {
    await app.fill('Find a folder', '')
    await walk(path)
  }
  // A quick press while opening a folder mustn't add its parent. An older answer may come last.
  await app.click('Up', 'button'); await app.see(`Folder: ${MEDIA}`)
  const add = await app.see('Add library', { role: 'button' }), from = door.log.length
  door.holdReply = /Environment\/DirectoryContents/i
  await app.click('shows', 'button')
  await until('the folder waiting at the door', () => door.queue.length > 0, 5000)
  await app.see(`Opening ${join(MEDIA, 'shows')}…`)
  await app.clickAt(add.x + add.w / 2, add.y + add.h / 2)
  await app.click('music', 'button'); await app.see(`Folder: ${path}`)
  assert.ok(!door.log.slice(from).some(l => l.startsWith('POST /Library/VirtualFolders')))
  door.open()
  await app.click('Add library', 'button')
  try {
    await app.see('Home', { role: 'heading' })
    await library('Records')
    await app.click('Low Water', 'button')
    await app.see('Sand Flats', { role: 'button' })
    const libraries = (await api.get('/Library/VirtualFolders')).json
    assert.equal(libraries.find(l => l.Name === 'Records')?.CollectionType, 'music')
    assert.deepEqual(libraries.find(l => l.Name === 'Records').Locations, [path])
  } finally { await api.del('/Library/VirtualFolders?name=Records') }
})
scenario('APP-800 APP-801 APP-802 what each person may do', async () => {
  const kid = (await api.post('/Users/New', { Name: 'minnow', Password: 'Minnow-Pass' })).json, policy = async () => (await api.get(`/Users/${kid.Id}`)).json.Policy, turns = async (label, is) => { await app.click(label); await until(label, async () => is(await policy())) }
  try {
    await home(); await settings(); await app.click('Users', 'button'); await app.see('Users', { role: 'heading' }); await app.see('Standard user')
    // Opening a person asks again. Return the old list after the first change has been saved.
    door.holdReply = /^\/Users$/i
    await app.click('minnow', 'button'); await app.see('minnow', { role: 'heading' }); await app.see('Permissions'); await app.see('Maximum age rating')
    await until('the old list of people', () => door.queue.length === 1, 5000)
    await turns('Downloads', p => !p.EnableContentDownloading); door.open()
    await turns('Remote access', p => !p.EnableRemoteAccess)
    assert.equal((await policy()).EnableContentDownloading, false, 'the second change kept the first')
    await turns('All libraries', p => !p.EnableAllFolders); await turns('Shows', p => p.EnabledFolders.length === 1)
    await app.click('13', 'button'); await until('the age', async () => (await policy()).MaxParentalRating === 13); await until('what that means', async () => /Titles above 13 and unrated titles are hidden[.]/.test((await app.text()).join(' '))); await turns('Any', p => p.MaxParentalRating == null)
    await app.click('Back', 'button'); await app.see('Selected libraries · No downloads · Local network only'); await app.click('Back', 'button'); await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
    // They see it at once, and have no such button.
    await out(); await app.see('Sign in', { role: 'button' }); await signIn('minnow', 'Minnow-Pass'); await app.see('Shows', { role: 'button' }); assert.equal(await app.find('Movies', 'button'), undefined); await settings(); await app.see('Sign out', { role: 'button' }); assert.equal(await app.find('Users', 'button'), undefined); assert.equal(await app.find('Plugins', 'button'), undefined)
  } finally { await api.del(`/Users/${kid.Id}`) }
})

// --- finding something to watch ---------------------------------------------------------------
scenario('APP-10 APP-12208 APP-12209 home shows only rows that have something', async () => {
  const list = (await api.post('/Playlists', { Name: 'Mine', Ids: [(await movie('Long Drift')).Id], UserId: api.userId })).json.Id
  await home(); await app.see('Recently added', { role: 'heading' })
  assert.equal(await app.find('Continue watching'), undefined); assert.equal(await app.find('Next up'), undefined)
  await app.see('Playlists', { role: 'button' }); assert.equal(await app.find('Collections'), undefined); assert.equal((await api.del(`/Items/${list}`)).status, 204)
  await api.watchTo((await movie('Long Drift')).Id, 100); await api.watched((await api.episodes())[0].Id)
  app = await person.reopen()
  const rows = []; for (const n of ['Continue watching', 'Recently added', 'Everything']) rows.push((await app.see(n, { role: 'heading' })).y)
  assert.deepEqual(rows, rows.toSorted((a, b) => a - b))
  // What was begun comes first, then the next episode of the show, which has its own place no more.
  // The film and the next episode come in separate answers. Either may arrive last.
  await app.see('Resume Long Drift', { role: 'button' }); await app.see('Next episode · S1 E2')
  const names = await app.buttons(), begun = names.indexOf('Resume Long Drift'), then = names.indexOf('Play Fin Tales S01E02')
  assert.ok(begun >= 0 && then > begun, names.join()); assert.equal(await app.find('Next up'), undefined)
  const size = await app.size()
  await app.resize(480, 640)
  const recent = async () => (await app.see('Recently added', { role: 'heading' })).y
  const y = await recent()
  if (CLIENT === 'web') {
    const card = await app.see('Resume Long Drift', { role: 'button' })
    const x = card.x + card.w / 2, middle = card.y + card.h / 2
    await app.page.mouse.move(x, middle)
    await app.page.mouse.wheel(120, 4)
    await app.see('Play Fin Tales S01E02', { role: 'button' })
    assert.equal(await recent(), y)
    await app.page.mouse.wheel(-120, 0)
    await app.see('Resume Long Drift', { role: 'button' })
    await app.touch([{ x, y: middle }, { x: x - 120, y: middle }], 150)
    await app.see('Play Fin Tales S01E02', { role: 'button' })
    await app.click('Previous titles', 'button')
    await app.see('Resume Long Drift', { role: 'button' })
    await app.page.mouse.move(x, middle)
    await app.page.mouse.wheel(3, 80)
    await until('Home to scroll vertically', async () => await recent() < y, 3000)
    await app.key('home')
    await until('Home to return to the top', async () => await recent() === y, 3000)
  } else {
    const card = await app.see('Resume Long Drift', { role: 'button' })
    app.x11('mousemove', '--window', app.win, Math.round(card.x + card.w / 2), Math.round(card.y + card.h / 2), 'click', 7)
    const edge = async () => { const c = await app.find('Resume Long Drift', 'button'); return c && c.x + c.w }
    await until('a single wheel step', async () => Math.abs(await edge() - card.x - card.w + 24) < 1, 3000)
    assert.equal(await recent(), y)
    app.x11('click', '--repeat', 22, '--delay', 20, 7)
    await until('the last card', async () => Math.abs((await app.find('Play Fin Tales S01E02', 'button'))?.x - card.x) < 1, 3000)
    app.x11('click', '--repeat', 22, '--delay', 20, 6)
    await until('the first card', async () => Math.abs(await edge() - card.x - card.w) < 1, 3000)
  }
  await tabTo('Resume Long Drift'); await app.key('up')
  await until('the enabled arrow', async () => (await focused())?.name === 'Next titles', 3000)
  await app.key('enter'); await app.see('Play Fin Tales S01E02', { role: 'button' })
  await until('the return arrow', async () => (await focused())?.name === 'Previous titles', 3000)
  assert.equal(await recent(), y)
  await app.click('Previous titles', 'button'); await app.see('Resume Long Drift', { role: 'button' })
  await app.resize(size.width, size.height)
  await app.click('Resume Long Drift', 'button'); await app.see('Pause', { role: 'button', ms: 20000 })
  await until('a place after the one it was left at', async () => (await app.position()) >= 98, 10000); await app.key('escape'); await app.see('Continue watching', { role: 'heading' })
  await app.key('end'); await app.see('Red Tide', { role: 'button' })
  await app.key('home'); await app.see('Continue watching', { role: 'heading' })
})
const FILMS = ['Blue Reef', 'Deep Trench', 'A Green Sea', 'Long Drift', 'Red Tide']
// The grid's button covers the poster and the 42 points for the title and year below it.
const posterBox = card => ({ ...card, h: card.h - 42 })
scenario('APP-11 a library lists its films by name', async () => {
  await home(); await tabTo('Movies'); await app.key('enter'); await app.see('Movies', { role: 'heading' })
  await app.see('Red Tide', { role: 'button' })
  const search = await app.see('Search', { role: 'textbox' })
  await tabTo('Shows'); await app.key('enter'); await app.see('Fin Tales', { role: 'button' })
  await until('focus stays on Shows', async () => (await focused())?.name === 'Shows', 3000)
  near((await app.find('Search', 'textbox')).x, search.x, 1, 'Search stays in place')
  await app.key('enter'); await app.see('Everything', { role: 'heading' })
  await library('Movies')
  await until('all the films in order', async () => (await app.buttons()).filter(b => FILMS.includes(b)).join() === FILMS.join())
  for (const [width, height, columns] of CLIENT === 'web' ? [[390, 844, 2], [320, 568, 2]] : [[480, 640, 3]]) {
    await app.resize(width, height)
    const films = (await app.controls()).filter(b => b.role === 'button' && FILMS.includes(b.name))
    const row = films.filter(b => b.y === films[0].y)
    assert.equal(row.length, columns, `posters across at ${width}`)
    near(row[0].x, width - row.at(-1).x - row.at(-1).w, 2, 'equal margins')
    for (const [i, b] of row.entries()) {
      near(posterBox(b).h, b.w * 1.5, 1, 'poster shape')
      if (i) assert.ok(b.x > row[i - 1].x + row[i - 1].w, 'gap between posters')
    }
  }
  const last = () => app.find('Red Tide', 'button'), { height } = await app.size()
  // The picture itself can already fit while the year below it is still out of view.
  const before = (await last())?.y ?? height
  await app.key('end')
  const y = await until('the last row to scroll into view', async () => {
    const b = await last()
    return b && b.y < before && b.y >= 0 && b.y + b.h <= height && b.y
  }, 5000)
  await app.click('Red Tide', 'button'); await app.see('Play', { role: 'button' }); await app.click('Back', 'button')
  await until('the same place in the grid', async () => Math.abs((await last())?.y - y) <= 1, 5000)
})
const shown = async () => (await app.buttons()).filter(b => FILMS.includes(b)).join(), order = (what, films) => until(`${what}: ${films}`, async () => await shown() === films.join())
scenario('APP-1113 sorting a library', async () => {
  const [green, blue, deep, red, long] = ['A Green Sea', 'Blue Reef', 'Deep Trench', 'Red Tide', 'Long Drift']
  await home()
  const other = CLIENT === 'web' && await app.tab()
  if (other) { await other.see('Movies', { role: 'button' }); await app.page.bringToFront() }
  await library('Movies'); await order('by name', FILMS); await app.click('Sort: Name', 'button'); await app.click('Z to A', 'button'); await order('from Z', FILMS.toReversed())
  await app.click('Release date', 'button'); await order('newest', [deep, blue, red, long, green]); await app.click('Oldest first', 'button'); await order('oldest', [green, long, red, blue, deep])
  await app.see('Newest first', { role: 'button' }); await app.click('Sort: Release date', 'button'); await app.gone('Oldest first', 2000)
  await app.click('Sort: Release date', 'button'); await app.see('Oldest first', { role: 'button' }); await app.key('escape'); await app.gone('Oldest first', 2000)
  if (other) {
    await other.page.bringToFront(); await other.click('Shows', 'button')
    await other.click('Sort: Name', 'button'); await other.click('Length', 'button')
    await other.see('Sort: Length', { role: 'button' }); await other.key('escape')
    await other.click('Back', 'button'); await other.click('Settings', 'button')
    await other.click('Audio language', 'button'); await other.click('English', 'button')
    await other.see('Settings', { role: 'heading' }); await other.page.close()
  }
  // It stays, here and after closing.
  await app.click('Back', 'button'); await library('Movies'); await order('again', [green, long, red, blue, deep]); app = await person.reopen(); await app.see('Movies', { role: 'button' }); if (!await app.find('Sort: Release date', 'button')) await library('Movies'); await order('after closing', [green, long, red, blue, deep])
  await app.click('Sort: Release date', 'button'); await app.click('Name', 'button'); await order('by name again', FILMS)
  const random = () => door.log.filter(l => l.includes('sortBy=Random')).length, before = random()
  await app.click('Random', 'button'); await until('one random order', () => random() > before, 5000)
  await app.key('escape'); await tabTo(blue); await app.key('enter'); await app.see(blue, { role: 'heading' })
  await app.click('Mark watched', 'button')
  const { Id } = await movie(blue)
  await until('marked watched', async () => (await api.state(Id)).Played, 5000)
  await app.click(deep, 'button'); await app.see(deep, { role: 'heading' })
  assert.equal(random(), before + 1)
})
scenario('APP-1114 filtering a library', async () => {
  const [blue, red] = (await api.movies()).Items.filter(i => /Blue Reef|Red Tide/.test(i.Name)); await api.watched(blue.Id); await api.post(`/UserFavoriteItems/${red.Id}?userId=${api.userId}`)
  try {
    await home(); await library('Movies'); await app.click('Filter', 'button'); await app.click('Unwatched', 'button'); await order('unwatched', FILMS.filter(f => f !== 'Blue Reef')); await app.see('Filter (1)', { role: 'button' })
    await app.click('Watched', 'button'); await order('watched', ['Blue Reef']); await app.click('Favourites', 'button'); await app.see('No matches'); await app.see('Filter (2)', { role: 'button' }); await app.click('Watched', 'button'); await order('favourites', ['Red Tide'])
    await app.key('escape'); await app.click('Red Tide', 'button'); await app.click('Unfavourite', 'button')
    await until('the favourite cleared', async () => !(await api.state(red.Id)).IsFavorite, 5000)
    await app.click('Red Tide', 'button'); await app.see('No matches')
    await app.click('Show all', 'button'); await order('all', FILMS); assert.ok(!await app.find('Show all', 'button'))
    // Two genres that nobody else has.
    for (const [film, genre] of [[blue, 'Sea & Sand'], [red, 'Nordic']]) { const d = (await api.get(`/Items/${film.Id}?userId=${api.userId}`)).json; assert.equal((await api.post(`/Items/${film.Id}`, { ...d, Genres: [genre], GenreItems: [{ Name: genre }] })).status, 204) }
    await app.click('Back', 'button'); await library('Movies'); await app.click('Filter', 'button'); await app.click('Sea & Sand', 'button'); await order('one genre', ['Blue Reef']); await app.click('Nordic', 'button'); await order('either', ['Blue Reef', 'Red Tide'])
    // The longest sort name beside a filter count used to push Show all past the edge.
    await app.resize(...CLIENT === 'web' ? [320, 568] : [480, 640])
    await app.click('Sort: Name', 'button')
    const last = () => app.see('Last watched', { role: 'button' }), before = await last()
    const filter = () => app.see('Filter (2)', { role: 'button' }), left = (await filter()).x
    await app.click('Last watched', 'button')
    const { width } = await app.size(), sort = await app.see('Sort: Last watched', { role: 'button' })
    const clear = await app.see('Show all', { role: 'button' })
    assert.ok(clear.x + clear.w <= width - sort.x + 1, 'Show all fits inside the library')
    near((await last()).y, before.y, 1, 'the choices stay under the finger')
    near((await filter()).x, left, 1, 'the longer sort name leaves Filter in place')
    await app.click('Show all', 'button'); await app.see('Filter', { role: 'button' })
  } finally { for (const film of [blue, red]) { const d = (await api.get(`/Items/${film.Id}?userId=${api.userId}`)).json; await api.post(`/Items/${film.Id}`, { ...d, Genres: [], GenreItems: [] }) } await api.watched(blue.Id, false); await api.del(`/UserFavoriteItems/${red.Id}?userId=${api.userId}`) }
})
scenario('APP-12 APP-14 a film keeps its title and actions in view', async () => {
  await home(); await film('Red Tide')
  await app.see('Red Tide', { role: 'heading' }); const all = (await app.text()).join('\n')
  assert.ok(!all.includes('(2019)'), all); assert.match(all, /\b2019\b/)
  for (const width of [480, 800, 1280, 800]) {
    await app.resize(width, 720)
    await until('Play stays in view after resizing', async () => {
      const play = await app.find('Play', 'button')
      return play && play.h >= 44 && play.y >= 0 && play.y + play.h <= 720
    }, 3000)
  }
})
scenario('APP-1115 playlists and collections', async () => {
  const [tide, reef, drift] = await Promise.all(['Red Tide', 'Blue Reef', 'Long Drift'].map(async n => (await movie(n)).Id)), made = []
  const cards = async () => (await app.buttons()).filter(b => FILMS.includes(b)).join()
  try {
    made.push((await api.post('/Playlists', { Name: 'Rainy days (2019)', Ids: [tide, reef, tide], UserId: api.userId })).json.Id); made.push((await api.post(`/Collections?name=Qxdeep&ids=${drift},${reef}`)).json.Id)
    await home(); await library('Playlists'); await app.click('Rainy days (2019)', 'button'); await app.see('Rainy days (2019)', { role: 'heading' }); await until('its own order', async () => await cards() === 'Red Tide,Blue Reef,Red Tide'); assert.ok(!(await app.buttons()).some(b => /^(Sort|Filter)/.test(b)))
    if (CLIENT === 'web') { await app.page.reload(); await app.see('Rainy days (2019)', { role: 'heading' }); await until('the same after reloading', async () => await cards() === 'Red Tide,Blue Reef,Red Tide') }
    await app.click('Blue Reef', 'button'); await app.see('Play', { role: 'button' }); await app.click('Back', 'button'); await app.see('Rainy days (2019)', { role: 'heading' }); await app.click('Back', 'button'); await app.see('Playlists', { role: 'heading' }); await app.click('Back', 'button')
    await library('Collections'); await app.click('Qxdeep', 'button'); await app.see('Qxdeep', { role: 'heading' }); await until('what is in it', async () => (await cards()).split(',').toSorted().join() === 'Blue Reef,Long Drift')
  } finally { for (const id of made) await api.del(`/Items/${id}`) }
})
scenario('APP-13 search as you type', async () => {
  await home(); await library('Movies')
  if (CLIENT === 'web') {
    await app.click('Red Tide', 'button'); await app.see('Play', { role: 'button' }); await app.click('Search', 'textbox')
    await app.resize(1024, 400); await ready('Search'); await app.resize(1280, 720)
  }
  await tabTo('Search')
  assert.ok(await app.find('Movies', 'heading'))
  await app.type('e'); await app.see('Fin Tales', { role: 'button' })
  assert.deepEqual((await app.buttons()).filter(b => FILMS.includes(b) || b === 'Fin Tales'), ['Fin Tales', ...FILMS.filter(b => /e/i.test(b))])
  await app.fill('Search', 'tr')
  await app.resize(480, 720); await ready('Search'); await app.type('e')
  await app.resize(1280, 720); await ready('Search'); await app.type('n')
  await until('the full query after resizing', async () => (await app.find('Search', 'textbox'))?.value === 'tren', 3000)
  await app.see('Deep Trench', { role: 'button' })
  await until('only the match', async () => (await app.buttons()).filter(b => FILMS.includes(b)).join() === 'Deep Trench')
  await app.fill('Search', 'fin tales'); await app.see('Fin Tales', { role: 'button' })
  assert.deepEqual((await app.buttons()).filter(b => b.startsWith('Fin Tales')), ['Fin Tales'])
  await app.fill('Search', 'fin tales s02e01'); await app.see('Fin Tales S02E01', { role: 'button' })
  await app.type('zzz'); await app.see('Nothing found')
  await app.fill('Search', 'fin tales s02e01'); await app.click('Fin Tales S02E01', 'button')
  await app.click('Poster of Fin Tales', 'button')
  await app.see('Season 2', { role: 'heading' })
  await app.click('Back', 'button'); await app.see('Fin Tales S02E01', { role: 'heading' })
  await app.click('Back', 'button'); await app.see('Fin Tales S02E01', { role: 'button' })
})
scenario('APP-14 APP-12206 a film page has its facts and actions', async () => {
  const { Id } = await movie('Long Drift'), original = await api.item(Id)
  // As long as real ones are.
  const plot = `A lighthouse keeper sets out to find a lost boat, and on the third night the sea gives back more than he had asked it for. What the village makes of it is another matter; some of them have waited eleven years for exactly this, and say so. Only the ferryman keeps quiet, and he is the one who was there. ${'Before the week is out there will be two funerals and a wedding, and somebody will have to explain the bell. '.repeat(5)}`.trim()
  try {
    assert.equal((await api.post(`/Items/${Id}`, { ...original, Overview: plot, People: [{ Name: 'Mira Lane', Type: 'Actor', Role: 'Keeper' }], Genres: ['Mystery'], GenreItems: [{ Name: 'Mystery' }] })).status, 204)
    await home(); await film('Long Drift')
    await app.see('Play', { role: 'button' })
    await app.click('Long Drift', 'button'); await app.gone('Play')
    await app.click('Long Drift', 'button'); await app.see('Play', { role: 'button' })
    const more = await app.see('Show more', { role: 'button' })
    assert.ok(more.y > (await app.see('Long Drift', { role: 'heading' })).y)
    await app.click('Show more', 'button'); await app.key('end'); await app.see('Show less', { role: 'button' })
    await app.see('Mira Lane'); await app.see('Keeper')
    // Check the expanded plot before another input can correct the line breaks.
    const lines = await until('the first lines of the plot', async () => {
      const text = (await app.controls()).filter(c => c.name.length > 20 && c.name !== plot && plot.includes(c.name))
      return text.length && text
    }, 5000)
    const most = Math.max(...lines.map(l => l.w))
    // Each line takes all the words that fit: the next one's first would be too much.
    assert.ok(lines.length > 3); lines.slice(1).forEach((next, n) => { const l = lines[n]; assert.ok(l.w * (1 + (next.name.split(' ')[0].length + 1) / l.name.length) > most - 16, `"${l.name}" ends early`) })
    await until('the plot, genre and cast', async () => { const words = (await app.text()).join(' '); return words.includes(plot) && words.includes('Mystery') && words.includes('Mira Lane') }, 5000)
  } finally { await api.post(`/Items/${Id}`, original) }
  await app.click('Show less', 'button'); await app.key('home')
  for (const b of ['Play', 'Mark watched', 'Favourite', 'Back']) await app.see(b, { role: 'button' })
  assert.match((await app.text()).join('\n'), /\b2010\b[\s\S]*\b7 min\b/)
  assert.ok(!(await app.buttons()).some(b => b.startsWith('Resume')))
  // The left edge, where there are no letters. Play is strawberry red until Resume takes its place.
  const f = join(person.home, 'main.png'), face = async (name, format = 'gray') => {
    const b = await app.see(name, { role: 'button' })
    const pixels = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=4:8:${Math.round(b.x + 5)}:${Math.round(b.y + b.h / 2 - 4)},scale=1:1:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', format, '-'])
    return format === 'gray' ? pixels[0] : pixels
  }
  // The button's name stays whole even when the visible words are cut short.
  // Compare the lettering itself with the wide window, and the space on either side of it.
  const actions = async resume => {
    const names = ['Play', 'Mark watched', 'Favourite', 'Add to a list'], widths = new Map()
    if (resume) names.unshift('Resume from 1:40')
    await app.see(names[0], { role: 'button' })
    // At 320 × 620 the poster used to grow over the last row. At 280 Play needs a row of its own.
    const sizes = CLIENT === 'web' ? [null, [320, 568], [320, 620], [280, 520], [520, 300], [750, 381]] : [null, [480, 640]]
    for (const size of sizes) {
      if (size) await app.resize(...size)
      const { width, height } = await app.size(); await app.screenshot(f)
      if (!size && resume) { assert.ok(await face('Resume from 1:40') > 180); assert.ok(await face('Play') < 60) }
      if (!size && !resume) {
        const [r, g, b] = await face('Play', 'rgb24')
        assert.ok(r >= 210 && r <= 230 && g < 45 && b > g + 20 && b < 80, `expected strawberry red, got ${r},${g},${b}`)
        assert.ok(await face('Mark watched') < 60)
      }
      const gray = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: width * height * 2 })
      for (const name of names) {
        const c = await app.see(name, { role: 'button' })
        if (size && CLIENT === 'web') assert.ok(c.h >= 44, `${name} has only ${c.h} pixels to tap at ${width} × ${height}`)
        // Resume has dark letters on gold. Stay inside its rounded corners.
        const dark = name.startsWith('Resume'), inset = dark ? 6 : 3
        let left = width, right = 0, top = height, bottom = 0
        for (let y = Math.ceil(c.y + inset); y < c.y + c.h - inset; y++) for (let x = Math.ceil(c.x + inset); x < c.x + c.w - inset; x++) {
          const pixel = gray[y * width + x]
          if (dark ? pixel < 100 : pixel > 150) { left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y) }
        }
        assert.ok(right > left, `no lettering on ${name}`)
        near((left + right + 1) / 2, c.x + c.w / 2, 2, `${name} across`)
        near((top + bottom + 1) / 2, c.y + c.h / 2, 3, `${name} down`)
        if (size) near(right - left, widths.get(name), 2, `all of ${name}`)
        else widths.set(name, right - left)
      }
    }
  }
  const wide = await app.size()
  await actions(false)
  await app.resize(wide.width, wide.height)
  await api.watchTo(Id, 100); await app.click('Back', 'button'); await app.click('Long Drift', 'button')
  await actions(true)
})
scenario('APP-15 watched and favourite change at once', async () => {
  const { Id } = await movie('Blue Reef'); await home(); await film('Blue Reef')
  for (const [on, off, key] of [['Mark watched', 'Mark unwatched', 'Played'], ['Favourite', 'Unfavourite', 'IsFavorite']]) {
    await app.click(on, 'button'); await app.see(off, { role: 'button', ms: 1500 }); await until(`${key} on the server`, async () => (await api.state(Id))[key] === true, 5000)
    await app.click(off, 'button'); await app.see(on, { role: 'button', ms: 1500 }); await until(`${key} cleared`, async () => (await api.state(Id))[key] === false, 5000)
  }
  if (CLIENT === 'web') {
    await app.click('Back', 'button'); await app.resize(600, 1050)
    await app.click('Filter', 'button'); await app.click('Unwatched', 'button'); await app.key('escape')
    await app.click('Blue Reef', 'button'); door.hold(/^\/UserPlayedItems\//i); await app.click('Mark watched', 'button')
    await until('the pending mark', () => door.queue.length > 0, 5000)
    await app.click('Long Drift', 'button'); await app.see('Long Drift', { role: 'heading' }); door.open()
    await until('Blue Reef watched', async () => (await api.state(Id)).Played, 5000)
    await app.gone('Blue Reef')
    const title = await app.see('Long Drift', { role: 'heading' })
    assert.ok(title.y < (await app.see('Red Tide', { role: 'button' })).y, 'details under the new first row')
    const drift = await movie('Long Drift')
    door.hold(/^\/UserPlayedItems\//i); await app.click('Mark watched', 'button')
    await until('the pending mark', () => door.queue.length > 0, 5000)
    await app.click('Add to a list', 'button'); await app.see('Lists for Long Drift', { role: 'heading' }); door.open()
    await until('Long Drift watched', async () => (await api.state(drift.Id)).Played, 5000)
    await app.click('Back', 'button'); await app.see('Mark unwatched', { role: 'button' })
    await app.click('Long Drift', 'button'); await app.gone('Long Drift')
  }
})
scenario('APP-16 a show lists its seasons and episodes', async () => {
  const [{ Id }] = await api.episodes(), pictures = door.log.length; await api.post(`/UserPlayedItems/${Id}?userId=${api.userId}`)
  assert.equal((await api.post(`/Items/${Id}/Images/Primary`, readFileSync(join(MEDIA, 'movies/Red Tide (2019)/poster.jpg')).toString('base64'), { raw: true, headers: { 'Content-Type': 'image/jpeg' } })).status, 204)
  await home()
  if (CLIENT === 'web') {
    await app.resize(610, 1030)
    const sort = await app.see('Sort: Name', { role: 'button' })
    const show = await until('the show in Everything', async () => (await app.controls()).find(c => c.name === 'Fin Tales' && c.role === 'button' && c.y > sort.y && c.h > 0), 5000)
    await app.clickAt(show.x + 20, show.y + 20); await app.see('Play Fin Tales S01E01', { role: 'button' })
    await tabTo('Play Fin Tales S01E01')
    for (const [key, name] of [['up', 'Blue Reef'], ['down', 'Play Fin Tales S01E01']]) {
      await app.key(key); await until('focus on ' + name, async () => (await focused())?.name === name, 3000)
    }
    await app.key('escape'); await app.gone('Season 1')
  }
  // High enough for all of them.
  await app.resize(1000, 1060); await library('Shows'); await app.click('Fin Tales', 'button')
  await app.see('Fin Tales S02E01', { role: 'button' })
  // Compare the two columns in the same frame, even as the row settles.
  const controls = await app.controls(), at = name => controls.find(c => c.name === name)
  const first = at('Fin Tales S01E01'), second = controls.find(c => c.name === 'Fin Tales S01E02' && c.role === 'button')
  assert.ok(at('Season 1').y < first.y && first.y === second.y && first.x + first.w <= second.x)
  assert.ok(at('Watched').y > first.y && at('Watched').y < at('Season 2').y)
  assert.ok(at('Season 2').y < at('Fin Tales S02E01').y)
  assert.equal(controls.filter(c => /^\d+ min$/.test(c.name)).length, 3)
  await until('its picture', async () => door.log.slice(pictures).some(l => l.includes(`/Items/${Id}/Images/Primary`)), 5000)
  await api.del(`/UserPlayedItems/${Id}?userId=${api.userId}`); await api.del(`/Items/${Id}/Images/Primary`)
  await tabTo('Fin Tales S01E01')
  await app.key('right')
  await until('the second episode title', async () => (await focused())?.name === 'Fin Tales S01E02', 3000)
  await app.key('enter'); await app.see('Mark watched', { role: 'button' }); await app.see('Fin Tales S01E02', { role: 'heading' })
  const homeIcon = await app.see('Home', { role: 'button' })
  assert.ok(homeIcon.x + homeIcon.w <= (await app.see('Back', { role: 'button' })).x)
  const links = (await app.controls()).filter(c => c.name === 'Fin Tales' && c.role === 'button')
  const show = links.at(-1)
  assert.ok(links.length === 2 && show.y + show.h <= (await app.see('Season 1 · Episode 2')).y)
  await app.clickAt(show.x + show.w / 2, show.y + show.h / 2); await app.see('Season 1', { role: 'heading' })
  await app.resize(1000, 640); await tabTo('Fin Tales S02E01')
  await app.key('enter'); await app.see('Fin Tales S02E01', { role: 'heading' }); await app.key('escape')
  await until('the episode title back in view with focus', async () => (await focused())?.name === 'Fin Tales S02E01', 3000)
  await app.click('Back', 'button'); await app.see('Shows', { role: 'heading' })
  if (CLIENT === 'web') {
    await app.resize(390, 500); await app.click('Fin Tales', 'button'); await app.see('Season 1')
    await app.page.mouse.move(200, 335); await app.page.mouse.wheel(0, 1500)
    const last = await app.see('Fin Tales S02E01', { role: 'button' })
    await app.click('Fin Tales S02E01', 'button'); await app.see('Mark watched', { role: 'button' })
    await app.click('Back', 'button')
    near((await app.see('Fin Tales S02E01', { role: 'button' })).y, last.y, 1, 'the same place in the show')
  }
})
scenario('APP-10 APP-12207 going on with a show', async () => {
  const all = await api.episodes(), next = async (button, name) => {
    // The page asks the server again each time it is opened, so what was seen before may show for a moment.
    await app.click('Fin Tales', 'button'); await until(`${name} beside "${button}"`, async () => { const at = await app.find(button, 'button'); return at && (await app.controls()).some(c => c.name === name && c.role !== 'button' && Math.abs(c.y - at.y) < 20) }, 5000)
  }
  const out = async () => { await app.click('Back', 'button'); await app.see('Shows', { role: 'heading' }) }
  await home(); await library('Shows'); await next('Play', 'Fin Tales S01E01'); await out()
  // Our episodes are short, and the server usually remembers no place in those.
  const usual = (await api.get('/System/Configuration')).json; await api.post('/System/Configuration', { ...usual, MinResumeDurationSeconds: 0 })
  try { await api.watchTo(all[0].Id, 4) } finally { await api.post('/System/Configuration', usual) }
  await next('Resume from 0:04', 'Fin Tales S01E01'); await out(); await app.click('Back', 'button'); await app.see('Continue watching', { role: 'heading' })
  assert.equal((await app.buttons()).filter(b => b === 'Resume Fin Tales S01E01').length, 1); assert.equal(await app.find('Next up'), undefined); await library('Shows')
  await api.watched(all[0].Id); await api.watched(all[1].Id); await next('Play', 'Fin Tales S02E01'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await app.see('Fin Tales S02E01'); await app.key('escape'); await app.see('Season 1', { role: 'heading' })
})
scenario('APP-17 a poster is shown when there is one', async () => {
  const before = door.log.length; await home(); await library('Movies')
  // The title is under it as well, brighter than the year.
  const card = posterBox(await app.see('Red Tide', { role: 'button' })), look = join(person.home, 'card.png'), under = async () => { await app.screenshot(look); return Math.max(...execFileSync('ffmpeg', ['-v', 'error', '-i', look, '-vf', `crop=60:16:${Math.round(card.x)}:${Math.round(card.y + card.h + 4)}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])) }
  await until('the title under the poster', async () => await under() > 200, 5000); await app.click('Red Tide', 'button')
  const poster = await app.see('Poster of Red Tide', { role: 'img' }); const f = join(person.home, 'poster.png'); await app.screenshot(f)
  const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=${Math.floor(poster.w / 2)}:${Math.floor(poster.h / 2)}:${Math.floor(poster.x + poster.w / 4)}:${Math.floor(poster.y + poster.h / 4)},scale=1:1:flags=area,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'])
  assert.ok(r > 150 && g < 90 && b < 90, `the poster is red, the screen has ${r},${g},${b}`)
  await app.click('Back', 'button'); await app.click('Blue Reef', 'button'); await app.see('Blue Reef', { role: 'heading' }); assert.equal(await app.find('Poster of Blue Reef'), undefined)
  // One dot per point. Only the poster that was opened needs a larger copy.
  const pixels = c => `fillWidth=${Math.round(c.w)}&fillHeight=${Math.round(c.h)}`
  const asked = () => door.log.slice(before).filter(l => /Images.Primary/.test(l)).map(l => /fillWidth=\d+&fillHeight=\d+/.exec(l)?.[0])
  await until('the larger one', async () => asked().includes(pixels(poster)), 5000); const sizes = asked()
  assert.ok(poster.w > card.w && poster.h > card.h)
  assert.deepEqual([...new Set(sizes)], [pixels(card), pixels(poster)])
  assert.equal(sizes.filter(s => s === pixels(poster)).length, 1)
  await app.click('Back', 'button'); await app.see('Red Tide', { role: 'button' })
  await app.resize(...CLIENT === 'web' ? [320, 568] : [480, 640])
  const small = posterBox(await app.see('Blue Reef', { role: 'button' }))
  assert.ok(small.w < card.w)
  await until('a poster sized for the narrow grid', () => asked().includes(pixels(small)), 5000)
  // Press the title below the picture.
  await app.clickAt(small.x + 24, small.y + small.h + 12); await app.see('Blue Reef', { role: 'heading' })
})
scenario('APP-18 Back and Escape return to the previous screen', async () => {
  await home(); await film('Red Tide'); await app.click('Back', 'button'); await app.see('Deep Trench', { role: 'button' })
  await app.click('Deep Trench', 'button'); await app.see('Play', { role: 'button' }); await app.key('escape'); await app.see('Red Tide', { role: 'button' })
  await app.key('escape'); await app.see('Home', { role: 'heading' }); await app.see('Shows', { role: 'button' })
  await film('Red Tide'); await app.click('Home', 'button'); await app.see('Home', { role: 'heading' })
})

scenario('APP-790 APP-791 play an album, skip a song and start on a song', async () => {
  let playlist
  const types = ['MusicArtist', 'MusicAlbum', 'Audio', 'MusicVideo']
  assert.equal((await api.post('/Library/VirtualFolders?name=Records&collectionType=music&refreshLibrary=false', {
    LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: join(MEDIA, 'music') }],
      TypeOptions: types.map(Type => ({ Type, MetadataFetchers: [], ImageFetchers: [] })) }
  })).status, 204)
  try {
    const songs = async () => (await api.items('recursive=true&includeItemTypes=Audio')).Items
    await scan(api, 'four songs', async () => (await songs()).filter(i => i.RunTimeTicks > 0).length === 4)
    const audioPlans = []
    if (CLIENT === 'web') {
      await app.page.route('**/PlaybackInfo?*', async route => {
        const req = route.request(), body = req.postDataJSON()
        if (body?.DeviceProfile?.DirectPlayProfiles?.some(profile => profile.Type === 'Audio')) audioPlans.push(body)
        await route.continue()
      })
      await app.page.evaluate(() => localStorage.setItem('peebee.kept', JSON.stringify({ quality: 420000 })))
      await app.page.reload()
    }
    await home(); await library('Records')
    await app.click('Sort: Name', 'button'); await app.click('Z to A', 'button')
    await until('albums from Z to A', async () => (await app.buttons()).filter(b => ['Low Water', 'Night Train', 'Wind Map'].includes(b)).join() === 'Wind Map,Night Train,Low Water', 5000)
    await app.click('Filter', 'button'); await app.click('Favourites', 'button'); await app.see('No matches')
    await app.click('Show all', 'button')
    await app.click('Low Water', 'button')
    await app.click('Play album', 'button')
    await app.see('Sand Flats', { role: 'heading' }); await moves()
    await app.see('Next song', { role: 'button' })
    await app.see('The Ferry', { role: 'heading', ms: 15000 }); await moves()
    assert.equal(await app.find('Next song', 'button'), undefined)
    await app.see('Play album', { role: 'button', ms: 15000 })
    await app.click('Play album', 'button')
    await app.see('Sand Flats', { role: 'heading' }); await moves()
    await app.click('Pause', 'button')
    await app.click('Next song', 'button'); await app.see('Previous song', { role: 'button' })
    await app.see('The Ferry', { role: 'heading' }); await moves()
    await app.click('Back', 'button'); await app.see('Play album', { role: 'button' }); await app.click('Stop music', 'button')
    await app.click('Back', 'button'); await app.click('Wind Map', 'button')
    await app.click('East Wind', 'button')
    await app.see('East Wind', { role: 'heading' }); await moves()
    if (CLIENT === 'web') {
      await app.click('Pause', 'button'); await app.see('Play', { role: 'button' })
      const at = await app.position()
      await app.page.goBack(); await app.see('Stop music', { role: 'button' })
      await app.page.goForward(); await app.see('Position', { role: 'slider' })
      assert.ok(await app.find('Play', 'button')); assert.equal(await app.position(), at)
    }
    await app.click('Back', 'button'); await app.see('Play album', { role: 'button' })
    if (CLIENT === 'web') {
      await app.click('Home', 'button'); await app.resize(800, 520)
      const top = (await app.see('Recently added', { role: 'heading' })).y
      await app.click('Play', 'button'); await app.click('Pause', 'button'); await app.key('tab')
      await until('Stop music focused', async () => (await focused())?.name === 'Stop music', 3000)
      assert.equal((await app.see('Recently added', { role: 'heading' })).y, top)
    }
    await app.click('Stop music', 'button')
    // A song ignores the saved film quality. Jellyfin needs an explicit limit to play above 8 Mbit/s.
    if (CLIENT === 'web') {
      assert.deepEqual(audioPlans.map(p => p.MaxStreamingBitrate), Array(5).fill(TARGET === 'jellyfin' ? 1_000_000_000 : undefined))
      // The local server lists only videos. Supply a music playlist with a song from another album.
      const tracks = await songs(), albums = (await api.items('recursive=true&includeItemTypes=MusicAlbum')).Items
      const Items = [tracks.find(t => t.Name === 'East Wind'), albums.find(i => i.Name === 'Low Water')]
      playlist = (await api.post('/Playlists', { Name: 'Across albums', Ids: Items.map(i => i.Id), UserId: api.userId })).json.Id
      await app.page.route('**/Playlists/' + playlist + '/Items?*', r => r.fulfill({ json: { Items, TotalRecordCount: Items.length } }))
      await app.resize(1280, 720); await app.page.reload(); await library('Playlists')
      await app.click('Across albums', 'button'); await app.click('Play all', 'button')
      await app.see('East Wind', { role: 'heading' }); await app.click('Next song', 'button')
      await app.see('Sand Flats', { role: 'heading' }); await app.click('Previous song', 'button')
      await app.see('East Wind', { role: 'heading' }); await moves(); await app.key('9')
      await app.see('Sand Flats', { role: 'heading', ms: 15000 })
      await app.click('Next song', 'button'); await app.see('The Ferry', { role: 'heading' })
      assert.equal(await app.find('Next song', 'button'), undefined)
      await moves(); await app.key('9'); await app.see('Play all', { role: 'button', ms: 15000 })
    }
  } finally { if (playlist) await api.del('/Items/' + playlist); await api.del('/Library/VirtualFolders?name=Records') }
})

// --- playing ----------------------------------------------------------------------------------
scenario('APP-20 Play shows the film and the time moves', async () => {
  await home(); await play('Red Tide'); await shows('Red Tide'); await moves()
})
scenario('APP-21 a file the client cannot decode still plays', async () => {
  // The web client has to ask for a transcode. The native one may decode HEVC itself.
  const from = door.log.length; await home(); await play('Deep Trench'); await shows('Deep Trench'); await moves()
  if (CLIENT === 'web') assert.ok(door.log.slice(from).some(l => /\.m3u8/.test(l)), 'expected an HLS request')
})
scenario('APP-60 an AV1 film keeps its picture when only its sound has to be converted', async () => {
  const dir = join(person.home, 'newer')
  // AC-3 sound needs converting in a browser. Only one of the two pictures does.
  const make = (name, colour, more = []) => {
    const d = join(dir, name); mkdirSync(d, { recursive: true })
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=320x180:r=24:d=40`, '-f', 'lavfi', '-i', 'sine=d=40', '-c:v', 'libsvtav1', '-preset', '12', '-g', '48', '-pix_fmt', 'yuv420p10le', '-c:a', 'ac3', ...more, join(d, `${name}.mkv`)], { stdio: 'ignore' })
  }
  make('Aurora (2024)', 'green')
  // On an ordinary screen, a grey of 100 nits in HDR10 (129) becomes about 183. A Jellyfin leaves it as it is (DIFF-779).
  const hdr = CLIENT === 'web' && TARGET === 'peebee'
  if (hdr) make('Northern Lights (2023)', '0x818181', ['-t', '12', '-bsf:v', 'av1_metadata=color_primaries=9:transfer_characteristics=16:matrix_coefficients=9'])
  assert.equal((await addLibrary(api, 'Newer', 'movies', dir)).status, 204)
  try {
    await scan(api, 'Aurora', async () => (await api.movies()).Items.filter(i => ['Aurora', 'Northern Lights'].includes(plain(i.Name)) && i.RunTimeTicks > 0).length === (hdr ? 2 : 1))
    await home(); app = await person.reopen(); await app.see('Newer', { role: 'button' }); const from = door.log.length; await library('Newer'); await app.click('Aurora', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 })
    const green = () => until('the picture', async () => { const c = await app.picture(); return c.g > 90 && c.r < 60 && c.b < 60 }, 20000); await green(); await moves()
    for (let i = 0; i < 2; i++) await app.key('right'); await until('the jump', async () => await app.position() > 19, 10000); await green(); await moves()
    if (CLIENT === 'web') { const asked = door.log.slice(from).filter(l => /\/hls1\//.test(l)); assert.ok(asked.length > 1); for (const l of asked) assert.match(l, /\/hls1\/main\/-?\d+\.mp4\?/) }
    if (hdr) {
      await backToLibrary('Newer')
      await app.click('Northern Lights', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves()
      const grey = await until('the grey picture', async () => { const c = await app.picture(); return c.r > 60 && c }, 10000)
      assert.ok(Object.values(grey).every(c => c >= 170 && c <= 194), JSON.stringify(grey))
    }
  } finally { await api.del('/Library/VirtualFolders?name=Newer&refreshLibrary=true') }
})
scenario('APP-22 pausing holds the picture and the time', async () => {
  await home(); await play('Long Drift'); await shows('Long Drift'); await moves()
  for (const toggle of [() => app.click('Pause', 'button'), () => app.key('space')]) {
    await toggle(); await app.see('Play', { role: 'button' }); await sleep(300)
    const at = await app.position(); await sleep(1200); assert.equal(await app.position(), at)
    if (await app.find('Play')) await app.key('space'); await app.see('Pause', { role: 'button' }); near(await app.position(), at, 1, 'continues from'); await moves()
  }
})
scenario('APP-23 skipping forward and back', async () => {
  await home(); await play('Long Drift'); await moves()
  const jump = async (act, by) => { const a = await app.position(); await act(); await until(`a jump of ${by} s`, async () => Math.abs((await app.position()) - a - by) <= 2, 6000) }
  await jump(() => app.click('Forward 10 seconds', 'button'), 10); await jump(() => app.key('right'), 10); await jump(() => app.click('Back 10 seconds', 'button'), -10); await jump(() => app.key('left'), -10)
  await moves(); await shows('Long Drift')
})
scenario('APP-24 resuming starts in the right place', async () => {
  await api.watchTo((await movie('Long Drift')).Id, 100); await home(); await play('Long Drift', 'Resume from 1:40')
  near(await app.position(), 100, 2, 'starts at'); await shows('Long Drift'); await moves()
})
for (const [how, act] of [['Back', () => app.click('Back', 'button')], ['Escape', () => app.key('escape')]]) {
  scenario(`APP-25 leaving with ${how} keeps your place`, async () => {
    const { Id } = await movie('Long Drift'); await home(); await play('Long Drift')
    // A lost answer to the first jump must not keep the last jump from the server.
    if (how === 'Back') door.holdReply = /Playing.Progress/
    for (let i = 0; i < 4; i++) { await app.key('right'); await sleep(300) }
    await until('the jump', async () => (await app.position()) >= 40, 8000); const at = await app.position()
    if (how === 'Back') await until('the last jump despite the missing answer', async () => (await api.state(Id)).PlaybackPositionTicks >= 40e7, 2000)
    // The page doesn't wait for the server.
    door.hold(/Playing\/Stopped/i); await act()
    const back = await until('the resume button', async () => (await app.buttons()).find(b => /^Resume from \d+:\d\d$/.test(b)))
    const [m, s] = back.match(/\d+/g).map(Number); near(m * 60 + s, at, 2, 'the button says'); door.open()
    await until('the place on the server', async () => Math.abs((await api.state(Id)).PlaybackPositionTicks / 1e7 - at) <= 2)
  })
}
scenario('APP-25 pausing before it begins, jumping and leaving keeps your place', async () => {
  const { Id } = await movie('Long Drift'); await home(); await film('Long Drift'); door.hold(/PlaybackInfo/i); await app.click('Play', 'button'); await app.see('Position'); await app.key('space'); await app.see('Play', { role: 'button' }); door.open()
  await sleep(1500); for (let i = 0; i < 6; i++) await app.key('right') // sleep: the film comes, and stays paused
  await until('the jump', async () => (await app.position()) >= 60, 8000); await sleep(500); await app.key('escape'); await until('the place on the server', async () => Math.abs((await api.state(Id)).PlaybackPositionTicks / 1e7 - 60) <= 2, 5000) // sleep: its picture
})
if (CLIENT === 'web') scenario('APP-25 closing one tab saves the jump, and changing your mind keeps playing', async () => {
  const { Id } = await movie('Long Drift'); await home()
  const other = await app.tab(); await other.see('Movies', { role: 'button' }); await app.page.bringToFront()
  const watching = async () => (await api.get('/Sessions')).json.filter(s => s.NowPlayingItem?.Id === Id).map(s => s.Id)
  const before = await watching(), playing = async () => (await watching()).some(id => !before.includes(id))
  await play('Long Drift'); door.far = 500; const n = door.log.length
  // The first time, choose to stay.
  await app.page.evaluate(() => { window.onbeforeunload = () => 'Stay?' })
  await skipToForty()
  const ask = app.page.waitForEvent('dialog', { timeout: 5000 })
  await Promise.all([ask.then(d => d.dismiss()), app.page.close({ runBeforeUnload: true })])
  await app.page.evaluate(() => { window.onbeforeunload = null })
  await moves(); assert.ok(await playing()); assert.ok(!door.log.slice(n).includes('POST /Sessions/Playing/Stopped'))
  // The first jump has got through. Its answer and the next jump are still waiting.
  door.holdReply = /Playing.Progress/; await app.key('right')
  await until('the answer about the jump', () => door.queue.length, 5000)
  const from = await app.position(), last = door.log.length
  await app.key('right'); const at = await until('the last jump', async () => { const t = await app.position(); return t >= from + 9 && t }, 5000)
  // Leave the other tab and the browser alone. Progress arriving after Stopped would start the session again.
  const closed = app.page.waitForEvent('close', { timeout: 5000 })
  await app.page.close({ runBeforeUnload: true }); await closed
  await until('the last place on the server', async () => Math.abs((await api.state(Id)).PlaybackPositionTicks / 1e7 - at) <= 2, 10000)
  await until('playback to end on the server', async () => !await playing(), 5000)
  assert.deepEqual(door.log.slice(last).filter(l => l.startsWith('POST /Sessions/Playing/')), ['POST /Sessions/Playing/Stopped'])
})
// On a slow line keep the browser alive, but close the film's tab without a beforeunload prompt.
for (const far of [0, 500]) {
  scenario(`APP-25 closing the window keeps your place${far ? ', also far from the server' : ''}`, async () => {
    const { Id } = await movie('Long Drift'); await home()
    const other = CLIENT === 'web' && far ? await app.tab() : null
    if (other) { await other.see('Movies', { role: 'button' }); await app.page.bringToFront() }
    await play('Long Drift'); door.far = far
    await skipToForty(); const at = await app.position(), n = door.log.length
    // Close the tab first. Killing the whole browser skips pagehide, like a crash.
    if (CLIENT === 'web') await app.page.close()
    app = other ?? await person.reopen()
    await until(`the server to have the place at ${at} s`, async () => {
      const t = (await api.state(Id)).PlaybackPositionTicks / 1e7
      const left = door.log.slice(n).includes('POST /Sessions/Playing/Stopped')
      if (other) assert.ok(left, 'closing the tab tells the server to stop')
      assert.ok(t >= at && t <= at + 3, `the server had ${t} s, ${left ? 'with' : 'without'} Stopped`)
      return true
    }, 10000)
  })
}
for (const [name, button, from] of [['Blue Reef', 'Play', 0], ['Long Drift', 'Resume from 5:50', 350]]) {
  scenario(`APP-26 ${name} is marked watched and Play has focus at the end`, async () => {
    const { Id } = await movie(name)
    if (from) await api.watchTo(Id, from)
    await home(); await film(name); await tabTo(button); await app.key('enter')
    await app.see('Pause', { role: 'button', ms: 20000 }); await shows(name); await tabTo('Back')
    // Most of it is skipped, but the end is really played.
    if (from) for (const at of [360, 370, 380, 390]) {
      await app.key('right'); await until(`the jump to ${at} s`, async () => (await app.position()) >= at, 5000)
    }
    await app.key('right')
    await app.see('Mark unwatched', { role: 'button', ms: 25000 }); assert.equal(await app.find('Pause'), undefined)
    // The page can show the mark before the server hears where the film stopped.
    await Promise.all([
      until('the server to mark the film watched', async () => (await api.state(Id)).Played === true, 3000),
      until('the focus back on Play', async () => (await app.find('Play', 'button'))?.focused, 3000)
    ])
  })
}
scenario('APP-26 whoever marks a film as unwatched right at its end is heard', async () => {
  const { Id } = await movie('Blue Reef'); await home(); await play('Blue Reef'); await shows('Blue Reef')
  // The server is slow to answer what it hears of the film, so that its end still waits when the button is pressed.
  door.hold(/Sessions\/Playing/i); await app.key('right'); await app.see('Mark unwatched', { role: 'button', ms: 25000 }); await app.click('Mark unwatched', 'button'); await app.see('Mark watched', { role: 'button' }); await sleep(500); door.open() // sleep: long enough to overtake
  // The film starts unwatched. Check that the end reached the server before undoing it.
  door.hold(/^\/UserPlayedItems\//i)
  await until('the request to mark the film unwatched', () => door.queue.length, 3000)
  assert.ok(door.log.includes('POST /Sessions/Playing/Stopped'))
  assert.equal((await api.state(Id)).Played, true); door.open()
  await until('the server to mark the film unwatched', async () => (await api.state(Id)).Played === false, 3000)
  await app.see('Mark watched', { role: 'button' })
})
scenario('APP-1110 the next episode starts by itself', async () => {
  const [one, two, three] = await api.episodes(), configuration = (await api.get(`/Users/${api.userId}`)).json.Configuration, auto = async on => assert.equal((await api.post(`/Users/Configuration?userId=${api.userId}`, { ...configuration, EnableNextEpisodeAutoPlay: on })).status, 204)
  const playing = async e => (await api.get('/Sessions')).json.some(s => s.NowPlayingItem?.Id === e.Id), seen = async e => (await api.state(e.Id)).Played
  const open = async e => {
    await app.see(`Play ${e.Name}`, { role: 'button' }); await scrollToEnd(e.Name)
    await app.click(e.Name, 'button'); await app.see(e.Name, { role: 'heading' })
    await scrollToEnd('Play')
    await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 })
  }
  if (CLIENT === 'native') await app.manage()
  await home(); await library('Shows'); await app.click('Fin Tales', 'button')
  // The line is gone in just the moment in which the app asks what comes next. It asks again once the
  // server has heard where the film is, which it does every ten seconds and here because of the pause.
  let lost = 0; door.loses = { test: u => /startItemId=/i.test(u) && !!++lost }; await open(one); await until('the question', () => lost, 5000); await sleep(1000); door.loses = null; await app.key('space'); await app.see('Play', { role: 'button' }); await app.key('space') // sleep: a lost question is sent once more at once
  await app.see('Play now', { role: 'button' }); await app.click('Hide', 'button')
  assert.equal(await app.find('Play now', 'button'), undefined)
  await until('the next one all the same', () => playing(two), 30000); await moves()
  // The last one of a season, and then the last one of all.
  await app.click('Full screen', 'button'); await until('a full screen', () => app.full(), 5000)
  await app.see('Play now', { role: 'button', ms: 25000 }); await app.see('Pause', { role: 'button' })
  await app.key('tab')
  await until('Tab goes straight from full screen to Play now', async () => (await focused())?.name === 'Play now', 3000)
  await app.click('Play now', 'button')
  await until('the next one', () => playing(three), 25000); assert.equal(await seen(two), true); assert.equal(await app.full(), true); await moves()
  await app.see('Mark unwatched', { role: 'button', ms: 25000 }); await app.see(one.Name, { role: 'heading' }); await until('the server to know', () => seen(three), 5000); assert.equal(await app.full(), false)
  await auto(false); try { await app.click('Back', 'button'); await open(one); await app.see('Mark unwatched', { role: 'button', ms: 25000 }); await app.see(one.Name, { role: 'heading' }); await sleep(1000); assert.equal(await playing(two), false); assert.equal(await app.find('Pause'), undefined) } finally { await auto(true) } // sleep: long enough for the next one to begin
})
scenario('APP-5317 films in folders of folders', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nested-')), put = (at, n) => { mkdirSync(join(dir, at, n), { recursive: true }); copyFileSync(join(MEDIA, 'movies/Red Tide (2019)/Red Tide (2019).mp4'), join(dir, at, n, `${n}.mp4`)) }; put('Space ones', 'Iron Moon (2008)'); put('', 'Plain Moon (2001)')
  try {
    assert.equal((await addLibrary(api, 'Nested', 'movies', dir)).status, 204); await scan(api, 'the films', async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=Moon')).Items.filter(i => i.RunTimeTicks > 0).length === 2)
    await home(); await library('Nested'); await app.see('Plain Moon', { role: 'button' }); assert.equal(await app.find('Space ones'), undefined); await app.click('Iron Moon', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await shows('Red Tide')
  } finally { await api.del('/Library/VirtualFolders?name=Nested'); rmSync(dir, { recursive: true, force: true }) }
})
scenario('APP-5160 a film in two files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'halves-')), d = join(dir, 'Two Reels (2004)'), names = ['A Green Sea (2005)', 'Long Drift (2010)']; let list; mkdirSync(d); names.forEach((n, i) => copyFileSync(join(MEDIA, 'movies', n, `${n}.mp4`), join(d, `Two Reels (2004) CD${i + 1}.mp4`)))
  try {
    assert.equal((await addLibrary(api, 'Reels', 'movies', dir)).status, 204); const found = async () => (await api.items('recursive=true&searchTerm=Two Reels&includeItemTypes=Movie')).Items; await scan(api, 'the film', async () => (await found()).some(i => i.PartCount === 2 && i.RunTimeTicks > 0))
    const [{ Id }] = await found(), [two] = (await api.get(`/Videos/${Id}/AdditionalParts?userId=${api.userId}`)).json.Items, playing = async id => (await api.get('/Sessions')).json.some(s => s.NowPlayingItem?.Id === id)
    if (CLIENT === 'native') await app.manage()
    await home(); await app.click('Reels', 'button'); await app.see('Back', { role: 'button' }); await app.click('Two Reels', 'button'); await app.see('Play part 2', { role: 'button' })
    await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await app.click('Full screen', 'button'); await until('a full screen', () => app.full(), 5000)
    await until('the second part', () => playing(two.Id), 30000); assert.equal((await api.state(Id)).Played, true); assert.equal(await app.full(), true); await moves()
    // Whoever stops in it is on the page of the film again, and can go on there.
    for (let i = 0; i < 3; i++) await app.key('right'); await until('30 seconds', async () => (await app.position()) >= 30, 10000); await app.click('Back', 'button'); await app.see('Two Reels', { role: 'heading' })
    let label; await until('its place', async () => { for (let n = 30; n < 45; n++) if (await app.find(label = `Resume part 2 from 0:${n}`)) return true }, 5000); assert.equal(await app.find('Play part 2'), undefined)
    await app.click(label, 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await until('it to go on there', async () => (await app.position()) >= 30, 5000); await until('the server to know', () => playing(two.Id), 5000)
    // In a list too, where nobody opened its page.
    list = (await api.post('/Playlists', { Name: 'Evening', Ids: [Id], UserId: api.userId })).json.Id
    await app.click('Back', 'button'); await app.see('Two Reels', { role: 'heading' }); await app.click('Home', 'button'); await app.see('Home', { role: 'heading' })
    await library('Playlists'); await app.click('Evening', 'button'); await app.click('Play all', 'button'); await until('the first part', () => playing(Id), 20000); await until('the second part again', () => playing(two.Id), 30000)
  } finally { if (list) await api.del(`/Items/${list}`); await api.del('/Library/VirtualFolders?name=Reels'); rmSync(dir, { recursive: true, force: true }) }
})
scenario('APP-1116 a list plays from its first film to its last', async () => {
  // Jellyfin looks a collection up by its name and may rename it, so this one's is nobody's.
  const eps = await api.episodes(), order = [eps[1].Id, eps[0].Id], made = []
  const playing = async id => (await api.get('/Sessions')).json.some(s => s.NowPlayingItem?.Id === id)
  try {
    made.push((await api.post('/Playlists', { Name: 'Backwards', Ids: order, UserId: api.userId })).json.Id); made.push((await api.post(`/Collections?name=Qxfin&ids=${(await api.show()).Id}`)).json.Id)
    await home(); await library('Playlists'); await app.click('Backwards', 'button'); await app.click('Play all', 'button')
    for (const id of order) await until('the next one', () => playing(id), 25000)
    // The episode after the last one isn't in the list.
    await app.see('Backwards', { role: 'heading', ms: 25000 }); await until('both are watched', async () => (await api.state(eps[0].Id)).Played && (await api.state(eps[1].Id)).Played, 5000)
    await app.click('Back', 'button'); await app.click('Back', 'button'); await library('Collections'); await app.click('Qxfin', 'button'); await app.click('Play all', 'button'); await until('the first episode', () => playing(eps[0].Id), 20000)
    await app.click('Back', 'button'); await app.see('Qxfin', { role: 'heading' })
  } finally { for (const id of made) await api.del(`/Items/${id}`) }
})
scenario('APP-1117 a film goes into a list and out of it', async () => {
  const { Id } = await movie('Red Tide'), reef = (await movie('Blue Reef')).Id, minnow = (await api.post('/Users/New', { Name: 'minnow', Password: 'Minnow-Pass' })).json, kid = await api.as('kid', 'minnow', 'Minnow-Pass'), made = []
  const inside = async list => ((await api.get(`/Playlists/${list}/Items?userId=${api.userId}`)).json?.Items ?? (await api.items(`parentId=${list}`)).Items).map(i => i.Id), on = async name => (await app.see(name, { role: 'switch' })).checked
  try {
    const mine = (await api.post('/Playlists', { Name: 'Mine', Ids: [reef], UserId: api.userId })).json.Id, theirs = (await kid.post('/Playlists', { Name: 'Not mine', Ids: [reef], UserId: kid.userId })).json.Id, set = (await api.post(`/Collections?name=Qxbox&ids=${reef},${Id}`)).json.Id; made.push(mine, theirs, set)
    await home(); await film('Red Tide'); await app.click('Add to a list', 'button'); await app.see('Lists for Red Tide', { role: 'heading' })
    assert.equal(await on('Mine'), false); assert.equal(await on('Qxbox (collection)'), true); assert.equal(await app.find('Not mine'), undefined)
    await app.click('Mine', 'switch'); await until('it is in', async () => (await inside(mine)).join() === `${reef},${Id}` && await on('Mine')); await app.click('Mine', 'switch'); await until('it is out', async () => (await inside(mine)).join() === reef && !await on('Mine'))
    await app.click('Qxbox (collection)', 'switch'); await until('it is out of the collection', async () => (await inside(set)).join() === reef)
    door.holdReply = /^\/Playlists$/
    await app.fill('New playlist', 'Tonight'); await app.click('Make playlist', 'button')
    await until('the playlist to be made', () => door.queue.length, 5000)
    await app.fill('New playlist', 'Secret'); door.open()
    await until('the new one', async () => await app.find('Tonight', 'switch') && await on('Tonight'))
    const list = (await api.items('recursive=true&includeItemTypes=Playlist')).Items.find(i => i.Name === 'Tonight').Id; made.push(list); assert.deepEqual(await inside(list), [Id])
    assert.equal((await app.find('New playlist', 'textbox')).value, 'Secret')
    await app.click('Only I can see it', 'switch'); await app.click('Make playlist', 'button'); await until('the private one', async () => await app.find('Secret', 'switch') && await on('Secret'))
    const secret = (await api.items('recursive=true&includeItemTypes=Playlist')).Items.find(i => i.Name === 'Secret').Id; made.push(secret); assert.deepEqual([(await kid.get(`/Playlists/${secret}`)).status, (await kid.get(`/Playlists/${list}`)).status], [404, 200])
    door.cut(); await app.click('Mine', 'switch'); await app.see("Can't reach the server, so that wasn't saved"); assert.equal(await on('Mine'), false); door.mend()
    door.holdReply = /\/Playlists\/.+\/Items\?ids=/
    await app.click('Mine', 'switch'); await until('the change to be made', () => door.queue.length, 5000)
    await app.key('escape'); await app.click('Blue Reef', 'button'); await app.see('Blue Reef', { role: 'heading' })
    await app.click('Add to a list', 'button'); await app.see('Lists for Blue Reef', { role: 'heading' })
    assert.equal(await on('Mine'), true); assert.equal(await on('Tonight'), false)
    await app.key('escape'); await app.click('Red Tide', 'button'); await app.see('Red Tide', { role: 'heading' })
    await app.click('Add to a list', 'button'); await app.see('Lists for Red Tide', { role: 'heading' })
    assert.equal(await on('Mine'), true); door.open()
    // Who isn't an administrator has no collections there.
    await app.click('Back', 'button'); await app.click('Back', 'button'); await app.click('Back', 'button'); await out(); await app.see('Sign in', { role: 'button' }); await signIn('minnow', 'Minnow-Pass'); await film('Red Tide'); await app.click('Add to a list', 'button')
    assert.equal(await on('Not mine'), false); assert.equal(await app.find('Mine'), undefined); assert.equal(await app.find('Qxbox (collection)'), undefined)
  } finally { for (const id of made) await api.del(`/Items/${id}`); await api.del(`/Users/${minnow.Id}`) }
})
scenario('APP-1118 a list can be deleted', async () => {
  const { Id } = await movie('Red Tide'), minnow = (await api.post('/Users/New', { Name: 'minnow', Password: 'Minnow-Pass' })).json, kid = await api.as('kid', 'minnow', 'Minnow-Pass'), names = async () => (await api.items('recursive=true&includeItemTypes=Playlist')).Items.map(i => i.Name).toSorted().join()
  const mine = (await api.post('/Playlists', { Name: 'Mine', Ids: [Id], UserId: api.userId })).json.Id, theirs = (await kid.post('/Playlists', { Name: 'Theirs', Ids: [Id], UserId: kid.userId })).json.Id
  try {
    await signIn('minnow', 'Minnow-Pass'); await app.see('Playlists', { role: 'button' }); await library('Playlists'); await app.click('Mine', 'button'); await app.see('Play all', { role: 'button' }); await app.see('Red Tide', { role: 'button' }); assert.equal(await app.find('Delete playlist'), undefined)
    await app.click('Back', 'button')
    // While the list isn't there yet, neither button is. Otherwise the second one would move the first.
    door.hold(/Playlists\/\w+\/Items/i); await app.click('Theirs', 'button'); await until('its own page', () => door.log.some(l => l.includes(`/Items/${theirs}?`)), 5000); await sleep(300); assert.equal(await app.find('Delete playlist'), undefined); door.open() // sleep: long enough to draw it
    await app.click('Delete playlist', 'button'); await app.see('Delete this playlist? The films in it stay.'); await app.click('Keep it', 'button'); await app.see('Play all', { role: 'button' }); assert.equal(await names(), 'Mine,Theirs')
    await app.click('Delete playlist', 'button'); await app.click('Delete', 'button'); await app.see('Playlists', { role: 'heading' }); await app.see('Mine', { role: 'button' }); await app.gone('Theirs'); assert.equal(await names(), 'Mine'); assert.equal((await api.get(`/Items/${Id}?userId=${api.userId}`)).status, 200)
  } finally { for (const id of [mine, theirs]) await api.del(`/Items/${id}`); await api.del(`/Users/${minnow.Id}`) }
})
scenario('APP-2020 a film that breaks off is over, and not watched', async () => {
  // As a download that stopped: the header says 400 s, and there are about 180. No client takes this kind of picture as it is in a browser.
  const dir = mkdtempSync(join(tmpdir(), 'broken-')), d = join(dir, 'Half Moon (2004)'), f = join(d, 'Half Moon (2004).mkv'); mkdirSync(d)
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=12:d=400', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=400', '-c:v', 'mpeg4', '-c:a', 'aac', f]); const b = readFileSync(f); writeFileSync(f, b.subarray(0, Math.floor(b.length * 0.45)))
  try {
    assert.equal((await addLibrary(api, 'Broken', 'movies', dir)).status, 204); await scan(api, 'the film', async () => (await api.items('recursive=true&searchTerm=Half Moon')).Items.some(i => i.RunTimeTicks)); const { Id } = (await api.items('recursive=true&searchTerm=Half Moon')).Items[0]
    await api.watchTo(Id, 160); await home(); await app.click('Broken', 'button'); await app.see('Back', { role: 'button' }) // The first page has a Half Moon too.
    await app.click('Half Moon', 'button'); await app.click('Resume from 2:40', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await app.click('Forward 10 seconds', 'button')
    await app.gone('Pause', 25000); await until('the server to know', async () => (await api.state(Id)).PlaybackPositionTicks > 171e7, 5000); const s = await api.state(Id); assert.equal(s.Played, false); assert.ok(s.PlaybackPositionTicks < 200e7, `${s.PlaybackPositionTicks / 1e7} s`)
  } finally { await api.del('/Library/VirtualFolders?name=Broken'); rmSync(dir, { recursive: true, force: true }) }
})
scenario('APP-27 APP-1693 subtitles can be turned on and off', async () => {
  await home(); door.hold(/\/PlaybackInfo\?/i); await play('Deep Trench')
  await until('the request for tracks', () => door.queue.length > 0, 5000)
  assert.equal(await app.find('Subtitles', 'button'), undefined, 'wait for the tracks before offering the control')
  door.open(); await chooseSubtitle((await subtitleChoices((await movie('Deep Trench')).Id))[0].label)
  await app.see('Hello from the trench', { ms: 6000 }); let t = await app.position(); await boxed('Hello from the trench'); assert.ok(t >= 1 && t <= 3, `shown at ${t} s`)
  await app.gone('Hello from the trench', 5000); await app.see('Still going down', { ms: 6000 }); t = await app.position(); assert.ok(t >= 5 && t <= 7, `shown at ${t} s`)
  await chooseSubtitle('Off'); await app.gone('Still going down', 1000)
})
async function subtitleChoices(id) {
  const tracks = (await api.item(id)).MediaSources[0].MediaStreams.filter(s => s.Type === 'Subtitle')
  const names = tracks.map(s => s.DisplayTitle?.replace(/ - Default$/, '') || s.Language || `Track ${s.Index}`)
  return tracks.map((track, i) => ({ ...track, label: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : `${names[i]} · Track ${track.Index}` }))
}
async function chooseSubtitle(name) {
  await app.click('Subtitles', 'button')
  await app.click(name, 'button')
}
scenario('APP-12211 the words of subtitles with styles, and not their drawings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'styles-')), d = join(dir, 'films/Drawn Words (2016)'); mkdirSync(d, { recursive: true })
  const styled = (f, words) => writeFileSync(f, `[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Arial,20\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${['{\\p1\\pos(9,9)}m 0 0 l 100 0 100 100 b 1.5 -2 3 4 5 6{\\p0}', `{\\an8\\i1}${words}{\\i0}`, 'Down here, too'].map(w => `Dialogue: 0,0:00:01.00,0:00:38.00,Default,,0,0,0,,${w}\n`).join('')}`)
  styled(join(dir, 'inside.ass'), 'Mind the step'); styled(join(d, 'Drawn Words (2016).en.ass'), 'From the side')
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=40', '-i', join(dir, 'inside.ass'), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:s', 'copy', '-metadata:s:s:0', 'language=ger', '-metadata:s:s:0', 'title=Commentary from the director and the original cast with descriptions of music and effects', join(d, 'Drawn Words (2016).mkv')])
  try {
    assert.equal((await addLibrary(api, 'Styles', 'movies', join(dir, 'films'))).status, 204); const film = async () => (await api.items('recursive=true&searchTerm=Drawn Words')).Items.find(i => i.RunTimeTicks); await scan(api, 'the film', film); const { Id } = await film()
    await home(); await settings(); await scrollToEnd('Subtitle size')
    await app.click('Subtitle size', 'button'); await app.see('25%', { role: 'button' }); await scrollToEnd('300%'); await app.click('300%', 'button')
    app = await person.reopen(); await library('Styles'); await app.click('Drawn Words', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves()
    if (CLIENT === 'native') assert.equal((await until('the server knows', async () => (await api.get('/Sessions')).json.find(s => s.NowPlayingItem?.Id === Id && s.PlayState.PlayMethod), 10000)).PlayState.PlayMethod, 'DirectPlay')
    const tracks = await subtitleChoices(Id)
    for (const [external, words] of [[false, 'Mind the step'], [true, 'From the side']]) {
      await chooseSubtitle(tracks.find(t => !!t.IsExternal === external).label)
      await app.see(words, { ms: 2500 }); assert.deepEqual((await app.text()).filter(x => /^m |100 0/.test(x)), [])
    }
    for (const t of tracks) {
      assert.ok(door.log.some(l => l.includes('/Subtitles/' + t.Index + '/') && /\/Stream\.ass(?:\?|$)/i.test(l)), 'the original styled track reaches the client')
    }
    const large = await app.see('From the side')
    assert.ok(large.h > 60, 'saved 300% subtitle size')
    const { height } = await app.size()
    assert.ok(large.y + large.h < height / 2, 'upper sign')
    const dialogue = await app.see('Down here, too')
    assert.ok(dialogue.y > height / 2 && dialogue.y + dialogue.h < (await app.see('Pause', { role: 'button' })).y)
    const at = await app.position()
    await until('four seconds of playback with no input', async () => (await app.position()) >= at + 4, 8500)
    near((await app.see('Down here, too')).y, dialogue.y, 1, 'dialogue with controls hidden')
    near((await app.see('From the side')).y, large.y, 1, 'upper sign with controls hidden')
    await app.key('k')
    await app.see('Play', { role: 'button' })
    near((await app.see('Down here, too')).y, dialogue.y, 1, 'dialogue after pause')
    const checkTime = async lower => {
      const bar = await app.see('Position'), x = bar.x + 7 + (bar.w - 14) * 20.5 / 40, y = bar.y + bar.h / 2
      await app.pull({ x, y })
      const time = await app.see('0:20')
      near(time.x + time.w / 2, x, 2, 'time follows the pointer')
      assert.ok(time.y >= lower.y + lower.h && time.y + time.h < y && y - time.y < 48)
      near((await app.see('Down here, too')).y, lower.y, 1, 'hover leaves dialogue in place')
      await app.pull({ x, y: 50 })
    }
    await checkTime(dialogue)
    await app.click('Subtitles', 'button')
    const smaller = await app.see('Smaller subtitles', { role: 'button' }), off = await app.see('Off', { role: 'button' })
    const cc = await app.see('Subtitles', { role: 'button' })
    assert.ok(smaller.y + smaller.h <= off.y && off.y + off.h < cc.y && off.x <= cc.x && off.x + off.w >= cc.x + cc.w / 2)
    await app.see('300%')
    if (CLIENT === 'web') {
      const { width } = await app.size()
      await app.resize(568, 320)
      await until('the menu clears the captions', async () => {
        const lower = await app.find('Down here, too'), step = await app.find('Smaller subtitles', 'button')
        return lower && step && lower.y + lower.h <= step.y && step.y < 320
      }, 3000)
      await app.key('escape')
      await app.gone('Smaller subtitles')
      const lower = await app.see('Down here, too')
      assert.ok(lower.y + lower.h <= (await app.see('Position')).y)
      await checkTime(lower)
      const paused = await app.position()
      await app.key('k')
      await app.key('right')
      await until('a skip with captions', async () => (await app.position()) >= paused + 9, 5000)
      near((await app.see('Down here, too')).y, lower.y, 1, 'dialogue during a skip')
      await moves()
      const video = app.page.locator('video')
      await video.dispatchEvent('waiting')
      const loading = await app.see('Loading')
      assert.ok(loading.y + loading.h <= (await app.see('From the side')).y)
      near((await app.see('Down here, too')).y, lower.y, 1, 'dialogue while buffering')
      await video.dispatchEvent('playing')
      await app.gone('Loading')
      await app.key('k')
      await app.resize(width, height)
      await app.click('Subtitles', 'button')
    }
    for (let size = 275; size >= 25; size -= 25) {
      await app.click('Smaller subtitles', 'button'); await app.see(size + '%')
    }
    const small = await app.see('From the side')
    assert.ok(small.h > 0 && small.h <= large.h / 10)
    const limit = await app.see('Smaller subtitles', { role: 'button' })
    await app.clickAt(limit.x + limit.w / 2, limit.y + limit.h / 2)
    await app.see('Off', { role: 'button' })
    for (const size of [50, 75, 100]) {
      await app.click('Larger subtitles', 'button'); await app.see(size + '%')
    }
    if (CLIENT === 'web') {
      const long = tracks.find(t => !t.IsExternal).label
      const full = await app.see(long, { role: 'button' })
      await app.resize(320, 640)
      await app.key('end')
      const narrow = await until('the long track name to wrap', async () => {
        const row = await app.find(long, 'button')
        return row?.h > full.h && row
      }, 3000)
      assert.ok(narrow.x >= 0 && narrow.x + narrow.w <= 320)
    }
  } finally { await api.del('/Library/VirtualFolders?name=Styles'); rmSync(dir, { recursive: true, force: true }) }
})
scenario('APP-12212 a picture subtitle can be turned off and on', async () => {
  // A black film, and white boxes in its middle for a subtitle, which the film is marked with. There is a new one every 2 s,
  // because Jellyfin leaves out one that already shows where the film goes on (DIFF-774).
  const dir = mkdtempSync(join(tmpdir(), 'disc-')), d = join(dir, 'films/White Box (2015)'); mkdirSync(d, { recursive: true })
  writeFileSync(join(dir, 'box.sup'), sup(320, 180, Array.from({ length: 29 }, (_, i) => [2 * i + 0.1, 2 * i + 2, 100, 70, 120, 40]))); writeFileSync(join(dir, 'words.srt'), '1\n00:00:01,000 --> 00:00:58,000\nIn words\n')
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=24:d=60', '-i', join(dir, 'box.sup'), '-i', join(dir, 'words.srt'), '-map', '0', '-map', '1', '-map', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:s:0', 'copy', '-c:s:1', 'srt', '-disposition:s:0', 'default', '-disposition:s:1', '0', join(d, 'White Box (2015).mkv')])
  const middle = async () => { const f = join(dir, 'now.png'); await app.screenshot(f); return execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', f, '-vf', 'crop=20:20', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']).reduce((a, b) => a + b, 0) / 400 }
  // Between two boxes it is dark for a moment only.
  let dark = 0; const drawn = on => { dark = 0; return until(on ? 'the box' : 'no box', async () => { const v = await middle(); if (v >= 60) dark = 0; else dark ||= Date.now(); return on ? v > 180 : dark && Date.now() - dark > 1000 }, 15000) }
  const how = way => CLIENT === 'web' || until(way, async () => (await api.get('/Sessions')).json.find(s => s.NowPlayingItem?.Name.startsWith('White Box'))?.PlayState.PlayMethod === way, 15000)
  try {
    assert.equal((await addLibrary(api, 'Discs', 'movies', join(dir, 'films'))).status, 204); await scan(api, 'the film', async () => (await api.items('recursive=true&searchTerm=White Box')).Items.some(i => i.RunTimeTicks))
    await home(); await library('Discs'); await app.click('White Box', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves(); await drawn(true); await how('Transcode')
    const [{ label: picture }, { label: words }] = await subtitleChoices((await api.items('recursive=true&searchTerm=White Box')).Items.find(i => i.RunTimeTicks).Id)
    const at = await app.position(); await chooseSubtitle(words); await app.see('In words', { ms: 10000 }); await drawn(false); await how('DirectPlay')
    await chooseSubtitle('Off'); await app.gone('In words', 3000); await drawn(false); await moves()
    if (CLIENT === 'native') door.holdReply = /PlaybackInfo/
    await chooseSubtitle(picture)
    if (CLIENT === 'native') {
      await until('pending subtitle request', () => door.queue.length, 3000)
      await moves()
      assert.equal(await app.find('Loading'), undefined)
      door.open()
    }
    await drawn(true); await how('Transcode'); const now = await app.position(); assert.ok(now > at && now < 50, `${at} and then ${now}`)
    // Somebody who presses on at once gets the last one.
    await chooseSubtitle(words); await chooseSubtitle('Off'); await drawn(false); await moves(); assert.equal(await app.find('In words'), undefined)
    // Whoever changes his mind while the server is away gets the last one too, and nothing that was asked for before it.
    door.cut(); await chooseSubtitle(picture); await until('a dropped playback request', () => door.droppedStream, 15000)
    // The browser can report a network failure before the app hears about it. Wait for both fetches to reject.
    if (CLIENT === 'web') await app.page.evaluate(() => {
      const ask = window.fetch, pending = window.subtitleRequests = new Set(['/Subtitles/', '/PlaybackInfo'])
      window.fetch = (...args) => {
        const reply = ask(...args)
        reply.catch(() => {
          for (const path of pending) if (String(args[0]).includes(path)) pending.delete(path)
          if (!pending.size) window.fetch = ask
        })
        return reply
      }
    })
    await chooseSubtitle(words)
    if (CLIENT === 'web') await app.page.waitForFunction(() => !window.subtitleRequests.size, null, { timeout: 15000 })
    const n = door.log.length; door.mend(); await app.see('In words', { ms: 10000 }); await drawn(false); await moves()
    assert.equal(door.log.slice(n).filter(l => /PlaybackInfo/.test(l)).length, CLIENT === 'native' ? 0 : 1, 'only a change of video needs another stream')
  } finally { await api.del('/Library/VirtualFolders?name=Discs'); rmSync(dir, { recursive: true, force: true }) }
}, 90000)
scenario('APP-12213 HDR films have the light of an ordinary screen', async () => {
  // A browser gets such a film converted, and a Jellyfin sends its light as it is stored (DIFF-779). The client can't put that right.
  if (CLIENT === 'web' && TARGET === 'jellyfin') return
  // Greys of 0, 20, 100, 400 and 1,000 nits, then a strong red, green and blue. The same numbers as for the server's streams (DIFF-779).
  const dir = mkdtempSync(join(tmpdir(), 'light-')), raw = join(dir, 'light.yuv'), colours = [0, 20, 100, 400, 1000].map(n => [n, n, n]).concat([[300, 30, 30], [30, 300, 30], [30, 30, 300]])
  for (const [name, kind, transfer] of [['Bright (2001)', 'pq', 'smpte2084'], ['Broadcast (2002)', 'hlg', 'arib-std-b67']]) {
    writeFileSync(raw, lights(kind, 640, 360, colours)); mkdirSync(join(dir, 'films', name), { recursive: true })
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-stream_loop', '-1', '-f', 'rawvideo', '-pix_fmt', 'yuv420p10le', '-s', '640x360', '-r', '24', '-i', raw, '-t', '40', '-c:v', 'libx265', '-preset', 'ultrafast', '-crf', '10', '-x265-params', `log-level=error:colorprim=bt2020:transfer=${transfer}:colormatrix=bt2020nc`, '-color_primaries', 'bt2020', '-color_trc', transfer, '-colorspace', 'bt2020nc', join(dir, 'films', name, `${name}.mkv`)])
  }
  try {
    assert.equal((await addLibrary(api, 'Light', 'movies', join(dir, 'films'))).status, 204); await scan(api, 'the films', async () => (await api.items('recursive=true&searchTerm=Br')).Items.filter(i => /^(Bright|Broadcast)/.test(i.Name) && i.RunTimeTicks).length === 2)
    await home()
    // Our own player has two ways to the screen. The one for a graphics chip runs without one too, only slower.
    for (const way of CLIENT === 'native' ? ['', 'draw'] : ['']) {
      if (way) { process.env.PEEBEE_SCREEN = way; app = await person.reopen() }
      await library('Light')
      for (const name of ['Bright', 'Broadcast']) {
        await app.click(name, 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves()
        const f = join(dir, 'now.png'), seen = async () => { await app.screenshot(f); return bars(f, 8, 'crop=iw:20:0:ih/3,') }; let got
        await until('the picture', async () => { got = await seen(); return got[4][0] > 60 }, 10000)
        const grey = (n, low, high) => assert.ok(got[n].every(c => c >= low && c <= high), `${name} ${way}: ${got[n]} is not from ${low} to ${high}, of ${got.join(' ')}`)
        grey(0, 0, 4); grey(1, 78, 98); grey(2, 170, 194); grey(3, 238, 254); grey(4, 250, 255)
        for (const n of [0, 1, 2]) { const c = got[5 + n]; assert.ok(c[n] > 220 && c.every((x, i) => i === n || x < 140), `${name} ${way}: ${c}`) }
        await app.click('Back', 'button'); await app.see('Play', { role: 'button' }); await app.click('Back', 'button'); await app.see('Light', { role: 'heading' })
      }
    }
  } finally { delete process.env.PEEBEE_SCREEN; await api.del('/Library/VirtualFolders?name=Light'); rmSync(dir, { recursive: true, force: true }) }
}, 90000)
scenario('APP-34954 a jump before the stream is there', async () => {
  // Deep Trench has to be converted for a browser.
  await home(); await film('Deep Trench')
  if (CLIENT === 'web') {
    // A pause while the player's own script is on its way must hold when it comes.
    door.hold(/hls\.js/); await app.click('Play', 'button'); await until('the script to be asked for', () => door.queue.length > 0, 5000)
    await app.click('Pause', 'button'); await app.see('Play', { role: 'button' }); door.open()
    door.hold(/\/hls1\/main\/1\.mp4/)
    const video = () => app.page.evaluate(() => { const v = document.querySelector('video'); return { ready: v.readyState, paused: v.paused, at: v.currentTime } })
    await until('the film to load', async () => (await video()).ready >= 2, 15000); await sleep(500) // sleep: long enough to start by itself
    const { paused, at } = await video(); assert.deepEqual({ paused, at }, { paused: true, at: 0 }); await app.see('Play', { role: 'button' })
    await app.click('Forward 10 seconds', 'button'); door.open()
    await until('a paused picture past a missing segment', async () => {
      const v = await video(); return v.ready >= 2 && v.paused && v.at >= 10 && v.at < 11
    }, 10000)
    await app.key('escape'); await app.see('Play', { role: 'button' }); await app.gone('Position')
  }
  door.hold(/master\.m3u8/); const n = door.log.length; await app.click('Play', 'button'); await app.see('Pause', { role: 'button' })
  if (CLIENT === 'web') await until('the list to be asked for', () => door.queue.length > 0, 5000)
  await app.click('Forward 10 seconds', 'button'); door.open(); await shows('Deep Trench'); const at = await app.position(); assert.ok(at >= 10 && at < 20, `it is at ${at} s`)
  await until('it to go on', async () => (await app.position()) >= at + 1, 10000); if (CLIENT === 'web') assert.ok(door.log.slice(n).some(l => /master\.m3u8/.test(l)))
})
scenario('APP-34952 another sound track', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tongues-')), d = join(dir, 'Two Tongues (2004)'); mkdirSync(d)
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=40', '-f', 'lavfi', '-i', 'sine=f=300:d=40', '-f', 'lavfi', '-i', 'sine=f=900:d=40', '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-c:a', 'aac', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=ger', join(d, 'Two Tongues (2004).mp4')])
  try {
    assert.equal((await addLibrary(api, 'Tongues', 'movies', dir)).status, 204); await scan(api, 'the film', async () => (await api.items('recursive=true&searchTerm=Two Tongues')).Items.some(i => i.RunTimeTicks)); const { Id } = (await api.items('recursive=true&searchTerm=Two Tongues')).Items[0]
    const [english, german] = (await api.item(Id)).MediaSources[0].MediaStreams.filter(s => s.Type === 'Audio').map(s => s.DisplayTitle.replace(/ - Default$/, '')), first = async () => (await api.post(`/Items/${Id}/PlaybackInfo?userId=${api.userId}`, {})).json.MediaSources[0].DefaultAudioStreamIndex
    await home(); await play('Red Tide'); assert.equal(await app.find('Audio'), undefined, 'there is only one'); await backToLibrary('Movies'); await app.click('Back', 'button')
    await app.click('Tongues', 'button'); await app.see('Back', { role: 'button' }); await app.click('Two Tongues', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await app.click('Forward 10 seconds', 'button'); await until('the jump', async () => (await app.position()) >= 11, 8000)
    await app.click('Audio', 'button')
    const sound = await app.see('Audio', { role: 'button' }), row = await app.see(english, { role: 'button' })
    assert.ok(row.y + row.h < sound.y && row.x <= sound.x && row.x + row.w >= sound.x + sound.w / 2)
    await app.click(german, 'button'); await app.gone(german, 2000); await until('the server to know', async () => (await first()) === 2, 5000)
    const at = await app.position(); assert.ok(at >= 11 && at < 25, `it is at ${at} s`); await until('it to go on', async () => (await app.position()) >= at + 1, 15000); assert.ok((await app.position()) < at + 12, 'it jumped')
    await app.click('Back', 'button'); await app.see('Play', { role: 'button' }); const n = door.log.length; await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await app.click('Audio', 'button'); await app.click(german, 'button')
    // A browser, which can only play a file's first sound, gets a stream with the other.
    if (CLIENT === 'web') await until('the stream with the one from before', () => door.log.slice(n).some(l => /AudioStreamIndex=2/.test(l)), 10000)
  } finally { await api.del('/Library/VirtualFolders?name=Tongues'); rmSync(dir, { recursive: true, force: true }) }
})
const FEEDBACK = 'Give feedback', QUESTION = 'What happened, or what would you like?'
async function feedbackForm(words) {
  await app.see(FEEDBACK, { role: 'heading' })
  await app.see(QUESTION, { role: 'textbox' })
  await until('the focus', async () => (await app.find(QUESTION, 'textbox')).focused, 3000)
  if (words) await app.fill(QUESTION, words)
}
scenario('APP-5300 a report in two presses and a sentence', async () => {
  door.desk = { on: false, got: [] }; await home(); await app.see('Recently added'); assert.equal(await app.find(FEEDBACK), undefined, 'they are switched off')
  door.desk.on = true; app = await person.reopen(); await app.see(FEEDBACK, { role: 'button' }); await play('Long Drift'); await moves()
  await app.click(FEEDBACK, 'button'); await feedbackForm('The picture jumped'); const n = door.log.length; await app.click('Send', 'button'); const pressed = Date.now(); await until('it is sent', () => door.desk.got.length, 5000); assert.ok(Date.now() - pressed < 1000, `it went out ${Date.now() - pressed} ms after the press`); await app.see('Sent, thank you', { role: 'heading' }); await app.see('It is number 7.')
  const [sent] = door.desk.got.map(b => JSON.parse(b)); assert.match(sent.Id, /^[0-9a-f]{32}$/); assert.deepEqual({ ...sent, Id: '' }, { Id: '', Text: 'The picture jumped', Details: false, App: { Build: '0.1.0' } }); assert.equal(door.desk.got.length, 1)
  await app.click('Close', 'button'); await app.see('Pause', { role: 'button' }); await moves(); assert.ok(door.log.slice(0, n).every(l => !/POST .*Report/.test(l)), 'nothing before the press')
  // Enter on Cancel must leave the draft unsent.
  await app.key('F8'); await feedbackForm('Never mind'); await tabTo('Cancel'); await app.key('enter')
  await app.see('Pause', { role: 'button' }); assert.equal(door.desk.got.length, 1)
  // Without the mouse, and with nothing to say.
  await app.key('F8'); await feedbackForm(); await app.key('enter'); await app.see('Sent, thank you', { role: 'heading' }); await app.key('Escape'); await app.see('Pause', { role: 'button' }); assert.equal(JSON.parse(door.desk.got[1]).Text, '')
})
scenario('APP-5301 what a report has in it', async () => {
  door.desk = { got: [] }; await home(); await play('Red Tide'); await app.click(FEEDBACK, 'button'); await feedbackForm('Look')
  await tabTo('Show what is sent'); await app.key('enter'); await app.see('This goes out'); assert.deepEqual(door.desk.got, []); const text = async () => (await app.text()).join(''); assert.ok(!/System/.test(await text()))
  await app.click('Add anonymous technical details'); await app.click('Show what is sent', 'button'); await until('the details', async () => /System/.test(await text()), 5000); await app.click('Send', 'button'); await app.see('Sent, thank you', { role: 'heading' })
  const [sent] = door.desk.got, { App, ...rest } = JSON.parse(sent); assert.equal(rest.Details, true); assert.equal(rest.ItemId, (await movie('Red Tide')).Id); assert.deepEqual(Object.keys(App), ['Name', 'Build', 'System', 'Screen', 'Driver', 'Page', 'Player', 'Method', 'Crash'])
  assert.equal(App.Page, 'player'); assert.match(App.Player, /^playing at \d+ s of \d+$/); assert.match(App.Screen, /\d+x\d+/); assert.ok(App.System); if (CLIENT === 'native') assert.ok(App.Driver); assert.equal(App.Crash, '')
  // A short name of a computer can be a part of a chip's.
  for (const secret of ['Red Tide', 'red tide', USER, ...hostname().length > 3 ? [hostname()] : [], door.url, new URL(door.url).host, api.token, person.home]) assert.ok(!sent.includes(secret), `${secret} is in ${sent}`)
  // It stays ticked.
  await app.click('Close', 'button'); await app.click(FEEDBACK, 'button'); await feedbackForm(); await app.key('enter'); await app.see('Sent, thank you', { role: 'heading' }); assert.equal(JSON.parse(door.desk.got[1]).Details, true)
})
scenario('APP-5301 the last line of a long preview is in reach', async () => {
  door.desk = { got: [], preview: 'I went back ten seconds and the picture caught up. '.repeat(25) + 'Finished.' }
  await home(); await app.see(FEEDBACK, { role: 'button' }); await app.key('F8'); await feedbackForm('Look')
  const [w, h] = CLIENT === 'web' ? [320, 568] : [480, 640]
  await app.resize(w, h)
  const cancel = await app.see('Cancel', { role: 'button' })
  assert.ok(cancel.x >= 0 && cancel.x + cancel.w <= w, 'all of Cancel fits')
  await app.click('Show what is sent', 'button'); await app.see('A report')
  near((await app.see('Cancel', { role: 'button' })).y, cancel.y, 1, 'preview leaves the buttons in place')
  if (CLIENT === 'web') {
    for (let n = 0; n < 3; n++) await app.touch([{ x: 160, y: h - 40 }, { x: 160, y: 40 }])
  } else app.x11('mousemove', 240, h - 40, 'click', '--repeat', 24, '--delay', 25, 5)
  await until('the last words on screen', async () => (await app.controls()).some(c =>
    c.name.endsWith('Finished.') && c.h > 0 && c.y >= 0 && c.y + c.h <= h), 5000)
  await app.key('escape'); await app.see('Movies', { role: 'button' })
  if (CLIENT === 'web') {
    // The same over a film.
    await app.resize(1280, 720); await play('Long Drift'); await app.key('F8'); await feedbackForm('Look'); await app.resize(w, h)
    await app.click('Show what is sent', 'button'); await app.see('A report')
    for (let n = 0; n < 3; n++) await app.touch([{ x: 160, y: h - 40 }, { x: 160, y: 40 }])
    await until('the last words over a film', async () => (await app.controls()).some(c =>
      c.name.endsWith('Finished.') && c.h > 0 && c.y >= 0 && c.y + c.h <= h), 5000)
  }
  assert.deepEqual(door.desk.got, [])
})
scenario('APP-5302 APP-5306 a report that can\'t go out now', async () => {
  const later = { State: 'Later', Url: 'https://github.com/someone/peebee/issues/new', Text: '' }; door.desk = { got: [], says: later }; await home(); await app.click(FEEDBACK, 'button'); await feedbackForm('Later then'); await app.click('Send', 'button'); await app.see('Kept, thank you', { role: 'heading' }); await app.click('Close', 'button')
  app = await person.reopen(); await until('the second try', () => door.desk.got.length === 2, 10000); delete door.desk.says; app = await person.reopen()
  // The third request can reach the server before the app has saved its answer.
  // Closing in that gap would correctly cause another try on the next start.
  await until('the third try and the empty outbox', async () => {
    if (door.desk.got.length !== 3) return false
    const kept = CLIENT === 'web' ? await app.page.evaluate(() => localStorage.getItem('peebee.kept')) : readFileSync(join(person.home, 'config/peebee/likes.json'), 'utf8')
    return JSON.parse(kept).unsent.length === 0
  }, 10000)
  assert.equal(new Set(door.desk.got).size, 1, 'the same one'); app = await person.reopen(); await app.see(FEEDBACK, { role: 'button' }); await app.see('Movies', { role: 'button' }); await sleep(500); assert.equal(door.desk.got.length, 3) // sleep: long enough for one more
  // A refusal and the draft should be visible together, even on a phone turned sideways.
  if (CLIENT === 'web') await app.resize(390, 270)
  const refusal = async (message, words) => {
    const reason = await app.see(message), field = await app.see(QUESTION, { role: 'textbox' })
    assert.equal(field.value, words)
    if (CLIENT !== 'web') return
    const { height } = app.page.viewportSize()
    const visible = c => assert.ok(c.y >= 0 && c.y + c.h <= height, `${c.name} at y=${c.y}–${c.y + c.h} must fit without scrolling`)
    visible(field); visible(reason)
    for (const name of ['Send', 'Show what is sent', 'Cancel']) {
      const button = await tabTo(name)
      visible(button)
      // A browser can report just the visible part of a 36-point button.
      assert.ok(button.h >= 36, `${name} is clipped to ${button.h}`)
    }
  }
  door.desk = { got: [], refuse: 413 }; door.holdReply = /\/Peebee\/Report$/
  await app.key('F8'); await feedbackForm('A long sentence'); await app.key('enter')
  try {
    await until('the pending report', () => door.queue.length, 5000)
    await app.see('Sending feedback…', { role: 'heading' })
    assert.equal(await app.find(QUESTION, 'textbox'), undefined)
    assert.deepEqual(await app.buttons(), ['Close'])
  } finally { door.open() }
  await refusal('The report is too long. Shorten it and try again.', 'A long sentence')
  if (CLIENT === 'web') await app.resize(520, 300)
  door.desk.refuse = 429; await app.fill(QUESTION, 'Shorter'); await app.click('Send', 'button')
  await refusal('Too many reports this hour. Try again later.', 'Shorter')
  if (CLIENT === 'web') await app.resize(360, 270)
  delete door.desk.refuse; await app.click('Send', 'button'); await app.see('Sent, thank you', { role: 'heading' })
  assert.deepEqual(door.desk.got.map(b => JSON.parse(b).Text), ['A long sentence', 'Shorter', 'Shorter'])
  await app.click('Close', 'button'); await app.see('Movies', { role: 'button' })
  // Only GitHub's page is opened.
  const what = await catchBrowser()
  door.desk.says = { State: 'Open', Url: 'https://elsewhere.example/', Text: 'x' }; await app.click(FEEDBACK, 'button'); await feedbackForm('One'); await app.click('Send', 'button'); await app.see('Almost there', { role: 'heading' }); assert.equal(await app.find('Open GitHub'), undefined); await sleep(300); assert.equal(await what(), undefined); await app.click('Close', 'button') // sleep: long enough to open it
  if (CLIENT === 'web') {
    // A failed copy would leave whatever was on the clipboard before the report.
    door.desk.says = { ...later, State: 'Open', Copy: true, Text: 'The whole report' }
    await app.page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied') } } }))
    await app.click(FEEDBACK, 'button'); await feedbackForm('Keep these words'); await app.click('Send', 'button')
    await refusal('Could not copy. Allow copying or shorten the text.', 'Keep these words')
    assert.equal(await what(), undefined)
    await app.page.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text } })
    await app.click('Send', 'button'); await until('the draft after copying', async () => await what() === later.Url, 5000)
    assert.equal(await app.page.evaluate(() => window.copied), 'The whole report')
    await app.page.evaluate(() => { delete navigator.clipboard; delete window.opened; delete window.copied })
    await app.click('Close', 'button'); await app.see('Movies', { role: 'button' })
  }
  door.desk.says = { ...later, State: 'Open' }; await app.click(FEEDBACK, 'button'); await feedbackForm('Two'); await app.click('Send', 'button'); await app.see('Open GitHub', { role: 'button' }); await until('the page', async () => await what() === later.Url, 5000)
})
async function catchBrowser() {
  const opened = join(person.home, 'opened'); if (CLIENT === 'web') await app.page.evaluate(() => { window.open = u => { window.opened = u } }); const what = async () => CLIENT === 'web' ? await app.page.evaluate(() => window.opened) : existsSync(opened) ? readFileSync(opened, 'utf8').trim() : undefined
  if (CLIENT === 'native') { const tools = join(person.home, 'tools'), path = process.env.PATH; mkdirSync(tools); writeFileSync(join(tools, 'xdg-open'), `#!/bin/sh\nprintf %s "$1" >'${opened}'\n`, { mode: 0o755 }); process.env.PATH = `${tools}:${path}`; try { app = await person.reopen() } finally { process.env.PATH = path } }
  return what
}
scenario('APP-5305 a GitHub draft at a Jellyfin stays on the device until Send', async () => {
  door.desk = TARGET === 'jellyfin' ? null : { missing: true }
  const what = await catchBrowser(), start = door.log.length, words = 'Jump & pause #2?'
  await home(); await app.see(FEEDBACK, { role: 'button' }); await app.key('F8'); await feedbackForm(words)
  assert.equal(await app.find('Let the server send reports by itself'), undefined)
  await app.click('Show what is sent', 'button'); await app.see('Peebee app 0.1.0')
  assert.ok(!(await app.text()).join(' ').includes('Page:'))
  await app.click('Add anonymous technical details'); await app.click('Show what is sent', 'button'); await app.see('Page: home')
  assert.equal(await what(), undefined)
  await app.click('Add anonymous technical details'); await app.click('Send', 'button'); await app.see('Almost there')
  await until('a draft', what, 5000)
  const url = new URL(await what())
  assert.equal(url.origin + url.pathname, 'https://github.com/wkrettek/peebee/issues/new')
  assert.deepEqual([...url.searchParams], [['labels', 'from the app'], ['title', words], ['body', words + '\n\nPeebee app 0.1.0']])
  assert.deepEqual(door.log.slice(start).filter(l => l.includes('/Peebee/Report')), ['GET /Peebee/Report'])
  await app.click('Close', 'button'); await app.see('Movies', { role: 'button' })
  await app.key('F8'); await feedbackForm(); await app.key('enter')
  await until('the default title', async () => new URL(await what()).searchParams.get('title') === 'Feedback', 5000)
})
scenario('APP-5304 the server\'s token', async () => {
  const SET = 'Let the server send reports by itself', other = (await api.post('/Users/New', { Name: 'urchin', Password: 'Urchin-Pass' })).json; door.desk = { got: [] }
  try {
    await home(); await app.click(FEEDBACK, 'button'); await feedbackForm()
    await app.click(SET, 'button'); await app.fill('GitHub token', 'sample'); await tabTo('Cancel'); await app.key('enter')
    await app.see(QUESTION, { role: 'textbox' }); assert.equal(door.desk.token, undefined)
    await app.click(SET, 'button'); await app.fill('GitHub token', 'github_pat_11SECRET'); await until('dots', async () => !(await app.text()).join('').includes('SECRET') && !((await app.find('GitHub token', 'textbox')).value ?? '').includes('SECRET'), 3000)
    await app.click('Save', 'button'); await app.see('The server sends reports by itself now.'); assert.equal(door.desk.token, 'github_pat_11SECRET')
    await app.click('Change how reports are sent', 'button'); await app.see('Remove the token', { role: 'button' })
    const [w, h] = CLIENT === 'web' ? [320, 568] : [480, 640]
    await app.resize(w, h)
    // The browser can clip the exposed bounds to the viewport. Check against the form itself.
    const field = await until('the token field in the resized window', async () => {
      const box = await app.find('GitHub token', 'textbox')
      return box && box.x >= 0 && box.x + box.w <= w && box
    }, 10000)
    for (const name of ['Save', 'Remove the token', 'Cancel']) {
      const c = await app.see(name, { role: 'button' })
      assert.ok(c.x >= field.x - 1 && c.y >= 0 && c.x + c.w <= field.x + field.w + 1 && c.y + c.h <= h, `${name} fits the form at ${w} × ${h}`)
    }
    await app.click('Cancel', 'button'); await app.see('Change how reports are sent', { role: 'button' })
    await app.click('Change how reports are sent', 'button'); await app.click('Remove the token', 'button'); await app.see('The server has no token any more.'); assert.equal(door.desk.token, ''); await app.see(SET, { role: 'button' }); await app.click('Cancel', 'button')
    await out(); await app.see('Sign in', { role: 'button' }); await signIn('urchin', 'Urchin-Pass'); await app.click(FEEDBACK, 'button'); await feedbackForm(); assert.equal(await app.find(SET), undefined)
  } finally { await api.del(`/Users/${other.Id}`) }
})
if (CLIENT === 'native') {
  scenario('APP-5303 after a crash', async () => {
    door.desk = { got: [] }; await home(); await app.see(FEEDBACK, { role: 'button' }); const gone = new Promise(r => app.proc.on('exit', r)); app.proc.kill('SIGKILL'); await gone; app = await person.reopen()
    await feedbackForm(); await app.see('Peebee ended by itself the last time. Do you want to tell us?'); await app.click('Cancel', 'button'); await app.see('Movies', { role: 'button' }); app = await person.reopen(); await app.see(FEEDBACK, { role: 'button' }); assert.equal(await app.find('What went wrong?'), undefined, 'only once'); assert.deepEqual(door.desk.got, [])
  })
}
scenario('APP-1112 a smaller quality', async () => {
  // Noise can't be made small, so it has the 3 Mbit/s that it is given.
  const dir = mkdtempSync(join(tmpdir(), 'quality-')), d = join(dir, 'Much To See (2004)'); mkdirSync(d)
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=60,noise=alls=40:allf=t', '-f', 'lavfi', '-i', 'sine=d=60', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-b:v', '3M', '-minrate', '3M', '-maxrate', '3M', '-bufsize', '3M', '-c:a', 'aac', join(d, 'Much To See (2004).mp4')])
  try {
    assert.equal((await addLibrary(api, 'Heavy', 'movies', dir)).status, 204); await scan(api, 'the film', async () => (await api.items('recursive=true&searchTerm=Much To See')).Items.some(i => i.RunTimeTicks)); const { Id } = (await api.items('recursive=true&searchTerm=Much To See')).Items[0]
    const how = async () => (await api.get('/Sessions')).json.find(s => s.NowPlayingItem?.Id === Id)?.PlayState.PlayMethod, is = want => until(`the quality at ${want}`, async () => (await app.see('Quality', { role: 'button' })).value === want, 3000), plays = async way => { await until(way, async () => await how() === way, 15000); await moves() }
    await home(); await play('Red Tide'); assert.equal(await app.find('Quality'), undefined, 'it is small already'); await backToLibrary('Movies'); await app.click('Back', 'button')
    await app.click('Heavy', 'button'); await app.see('Back', { role: 'button' }); await app.click('Much To See', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await plays('DirectPlay'); await is('Original')
    await app.click('Forward 10 seconds', 'button'); await until('the jump', async () => (await app.position()) >= 11, 8000); const n = door.log.length
    await app.click('Quality', 'button'); await app.see('2 Mbps', { role: 'button' }); assert.equal(await app.find('4 Mbps'), undefined, 'larger than the film'); await app.click('420 kbps', 'button'); await app.gone('2 Mbps', 2000)
    await plays('Transcode'); await is('420 kbps'); const at = await app.position(); assert.ok(at >= 11 && at < 30, `it is at ${at} s`); assert.ok(door.log.slice(n).some(l => /(master|main)\.m3u8\?.*VideoBitrate=\d{6}(?!\d)/i.test(l)), 'a small stream')
    // The next time too, until it is taken back.
    app = await person.reopen(); await library('Heavy'); await app.click('Much To See', 'button'); await app.see('Play', { role: 'button' }); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await plays('Transcode'); await is('420 kbps')
    if (CLIENT === 'web') await app.resize(320, 568)
    await app.click('Quality', 'button')
    if (CLIENT === 'web') {
      // Three choices fit, but two pairs leave none alone on the last row.
      const choices = []
      for (const name of ['Original', '2 Mbps', '1 Mbps', '420 kbps']) choices.push(await app.see(name, { role: 'button' }))
      await until('focus on current quality', async () => (await focused())?.name === '420 kbps', 3000)
      await app.key('up')
      await until('quality above', async () => (await focused())?.name === '2 Mbps', 3000)
      await app.key('left')
      await until('first quality', async () => (await focused())?.name === 'Original', 3000)
      const [a, b, c, d] = choices
      assert.ok(a.y === b.y && c.y === d.y && a.y + a.h <= c.y, 'two pairs of rates')
      for (const [l, r] of [[a, b], [c, d]]) assert.ok(l.x >= 0 && l.x + l.w <= r.x && r.x + r.w <= 320, 'both rates within reach')
    }
    await app.click('Original', 'button'); await plays('DirectPlay'); await is('Original')
  } finally { await api.del('/Library/VirtualFolders?name=Heavy'); rmSync(dir, { recursive: true, force: true }) }
})
// The Linux app has its own in player.test.mjs, where each picture is looked at.
if (CLIENT === 'web' && TARGET === 'peebee') scenario('APP-3230 the quality follows the line in a browser', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'follows-')), d = join(dir, 'Rough Sea (2004)'); mkdirSync(d); let line, other, mine
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=60,noise=alls=40:allf=t', '-f', 'lavfi', '-i', 'sine=d=60', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-b:v', '3M', '-minrate', '3M', '-maxrate', '3M', '-bufsize', '3M', '-c:a', 'aac', join(d, 'Rough Sea (2004).mp4')])
  try {
    assert.equal((await addLibrary(api, 'Waves', 'movies', dir)).status, 204); await scan(api, 'the film', async () => (await api.items('recursive=true&searchTerm=Rough Sea')).Items.some(i => i.RunTimeTicks))
    await talking(api, async () => {
      line = await openDoor(server.url); other = new Person(line.url); mine = await other.open(); await mine.fill('Name', USER); await mine.fill('Password', PASS); await mine.click('Sign in', 'button'); await mine.click('Waves', 'button'); await mine.click('Rough Sea', 'button'); await mine.click('Play', 'button'); await mine.see('Pause', { role: 'button', ms: 20000 })
      // From here on the film takes twice what the line gives.
      line.always({ rate: 150000 }); const n = line.log.length, pieces = () => line.log.slice(n).filter(l => /hls1/.test(l.path) && l.status === 200)
      await mine.click('Quality', 'button'); await mine.click('2 Mbps', 'button'); await until('it is converted', () => pieces().length > 3, 20000)
      const look = () => mine.page.evaluate(() => { const v = document.querySelector('video'); return { at: v.currentTime, parts: v.buffered.length, have: v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0, stops: window.stops } })
      await mine.page.evaluate(() => { window.stops = 0; document.querySelector('video').addEventListener('waiting', () => window.stops++) })
      const from = await look(); await sleep(12000) // sleep: the film goes on for so long
      const to = await look(), all = pieces(), changes = all.filter((l, i) => i && l.rate !== all[i - 1].rate)
      assert.ok(all[0].rate > 1500000, 'the first piece as it was chosen'); assert.equal(changes.length, 1, `${all.map(l => l.rate)}`); assert.ok(changes[0].joined && changes[0].rate < 700000)
      // What is loaded is one stretch without a hole, and it never waited for the line.
      assert.deepEqual([to.parts, to.stops], [1, 0]); assert.ok(to.at - from.at > 10, `${from.at} to ${to.at}`)
    })
  } finally { await other?.leave(); await line?.close(); await api.del('/Library/VirtualFolders?name=Waves'); rmSync(dir, { recursive: true, force: true }) }
}, 150000)
scenario('APP-12210 a film or a song with many bits a second plays as it is', async () => {
  // A Jellyfin that isn't told a limit takes 8 Mbit/s for one.
  const dir = mkdtempSync(join(tmpdir(), 'rate-')), films = join(dir, 'films'), d = join(films, 'Full Rate (2004)'), album = join(dir, 'music/Band/Wide Album'); mkdirSync(d, { recursive: true }); mkdirSync(album, { recursive: true })
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=12,noise=alls=40:allf=t', '-f', 'lavfi', '-i', 'sine=d=12', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '48', '-b:v', '12M', '-minrate', '12M', '-maxrate', '12M', '-bufsize', '12M', '-c:a', 'aac', join(d, 'Full Rate (2004).mp4')])
  try {
    // A song in surround, 24 bits at 96 kHz.
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=r=96000:d=12:a=0.5', '-af', 'pan=5.1|c0=c0|c1=0.9*c0|c2=0.8*c0|c3=0.7*c0|c4=0.6*c0|c5=0.5*c0', '-sample_fmt', 's32', '-c:a', 'flac', '-metadata', 'title=Wide Open', '-metadata', 'album=Wide Album', '-metadata', 'artist=Band', join(album, '01 Wide Open.flac')])
    assert.equal((await addLibrary(api, 'Loud', 'music', join(dir, 'music'))).status, 204); const song = async () => (await api.items('recursive=true&includeItemTypes=Audio&searchTerm=Wide Open&fields=MediaSources')).Items.find(i => i.RunTimeTicks);
    assert.equal((await addLibrary(api, 'Full', 'movies', films)).status, 204); const film = async () => (await api.items('recursive=true&searchTerm=Full Rate&fields=MediaSources')).Items.find(i => i.RunTimeTicks); await scan(api, 'both', async () => await film() && await song()); const rate = (await song()).MediaSources[0].Bitrate; assert.ok(rate > 9e6, `the song has only ${rate}`); const { Id, MediaSources: [m] } = await film(); assert.ok(m.Bitrate > 10e6, `it has only ${m.Bitrate}`)
    await home(); await library('Full'); await app.click('Full Rate', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves()
    const s = await until('the server knows', async () => (await api.get('/Sessions')).json.find(s => s.NowPlayingItem?.Id === Id && s.PlayState.PlayMethod), 10000); assert.equal(s.PlayState.PlayMethod, 'DirectPlay', JSON.stringify(s.TranscodingInfo?.TranscodeReasons))
    await backToLibrary('Full'); await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
    await library('Loud'); await app.click('Wide Album', 'button'); await app.click('Play album', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves()
  } finally { await api.del('/Library/VirtualFolders?name=Full'); await api.del('/Library/VirtualFolders?name=Loud'); rmSync(dir, { recursive: true, force: true }) }
})
scenario('APP-1190 a film from television has its shape and clean edges', async () => {
  // 16 by 9 in 720 by 576 dots, 50 moments a second in 25 pictures, and white bars that move across.
  const dir = mkdtempSync(join(tmpdir(), 'television-')); mkdirSync(join(dir, 'Televised (2004)'))
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', "color=black:s=720x576:r=50:d=8,geq=lum='if(lt(mod(X-N*4+7200\\,180)\\,60)\\,235\\,16)':cb=128:cr=128", '-vf', 'interlace,setsar=64/45', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-flags', '+ildct+ilme', '-x264opts', 'tff=1', '-pix_fmt', 'yuv420p', join(dir, 'Televised (2004)/Televised (2004).mkv')])
  assert.equal((await addLibrary(api, 'Television', 'movies', dir)).status, 204)
  try {
    await scan(api, 'the recording', async () => (await api.movies()).Items.some(i => plain(i.Name) === 'Televised' && i.RunTimeTicks > 0)); await home(); await library('Television'); await app.click('Televised', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 })
    // Every shot has to be clean, so nothing is asserted while waiting for the film.
    const { width } = await app.size(), look = async () => { const f = join(dir, 'shot.png'); await app.screenshot(f); return execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'crop=iw:200:0:240', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1e8 }) }
    await until('the film', async () => (await look()).filter(v => v > 200).length > 200 * width / 8, 15000); let left = width, right = 0
    for (let n = 0; n < 4; n++) {
      const dots = await look(), far = (a, b) => Math.abs(dots[a] - dots[b]) > 40; let rags = 0
      for (let i = width; i < dots.length - width; i++) { if (dots[i] > 150) { left = Math.min(left, i % width); right = Math.max(right, i % width) } if (far(i, i - width) && far(i, i + width) && !far(i - width, i + width)) rags++ }
      assert.ok(rags < 100, `${rags} ragged dots`); await sleep(230)
    }
    assert.ok(left < 60 && right > width - 60, `from ${left} to ${right} of ${width}`)
  } finally { await api.del('/Library/VirtualFolders?name=Television'); rmSync(dir, { recursive: true, force: true }) }
})
scenario('APP-1970 a jump in a recording goes where it should', async () => {
  // Each second is brighter than the last. Between two keyframes are 8 s, and only there can a player start.
  const dir = mkdtempSync(join(tmpdir(), 'recorded-')); mkdirSync(join(dir, 'Recorded (2005)'))
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', "color=black:s=320x180:r=25:d=40,geq=lum='20+5*floor(N/25)':cb=128:cr=128", '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '200', '-keyint_min', '200', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', join(dir, 'Recorded (2005)/Recorded (2005).ts')])
  assert.equal((await addLibrary(api, 'Recordings', 'movies', dir)).status, 204)
  try {
    await scan(api, 'the recording', async () => (await api.movies()).Items.some(i => plain(i.Name) === 'Recorded' && i.RunTimeTicks > 0)); await home(); await library('Recordings'); await app.click('Recorded', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves()
    await app.key('space'); await app.see('Play', { role: 'button' })
    const { width } = await app.size(), f = join(dir, 'shot.png')
    // A window shows black as 0 and white as 255, and the film has them at 16 and 235.
    const shown = async () => { await app.screenshot(f); const d = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=40:40:${width / 2 - 20}:240`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']); return ((d.reduce((a, b) => a + b) / d.length) * 219 / 255 + 16 - 20) / 5 }
    for (let n = 0; n < 2; n++) {
      const from = await app.position(); await app.key('right'); await until('the jump', async () => (await app.position()) >= from + 5, 8000)
      const at = await app.position(); let last; await until(`the picture at ${at} s`, async () => { last = await shown(); return Math.abs(last - at) <= 1.5 }, 6000).catch(() => assert.fail(`${at} s was asked for, and ${last.toFixed(1)} s is shown`))
    }
  } finally { await api.del('/Library/VirtualFolders?name=Recordings'); rmSync(dir, { recursive: true, force: true }) }
})
scenario('APP-28 APP-5321 a film that cannot be played says so, and why if its file is gone', async () => {
  const dir = join(person.home, 'broken'), name = 'Lost Reel (1999)'; mkdirSync(join(dir, name), { recursive: true })
  const f = join(dir, name, `${name}.mp4`); writeFileSync(f, readFileSync(`${MEDIA}/movies/Blue Reef (2021)/Blue Reef (2021).mp4`))
  assert.equal((await addLibrary(api, 'Lost', 'movies', dir)).status, 204)
  try {
    await scan(api, 'Lost Reel', async () => (await api.movies()).Items.some(i => plain(i.Name) === 'Lost Reel' && i.RunTimeTicks > 0)); writeFileSync(f, Buffer.alloc(readFileSync(f).length))
    // A good film first: a client that can't play anything would say the same.
    await home(); await play('Red Tide'); await shows('Red Tide'); app = await person.reopen(); await app.see('Lost', { role: 'button' })
    await library('Lost'); await app.click('Lost Reel', 'button'); await app.click('Play', 'button')
    // The file is there, and holds nothing that is a film. The app asks whether it is, and doesn't fetch it for that.
    const n = door.log.length
    await app.see("Can't play this", { ms: 20000 }); await app.see(FEEDBACK, { role: 'button' }); const asked = door.log.slice(n).filter(l => /\/Videos\/[^/]+\/stream\b/i.test(l)); assert.equal(asked.filter(l => l.startsWith('HEAD')).length, 1, asked.join()); assert.ok(!(await app.text()).join(' ').includes('missing')); await app.click('Back', 'button'); await app.see('Play', { role: 'button' })
    // Now it is gone. Nobody waits for one attempt after another to convert it.
    rmSync(f); await app.click('Play', 'button'); await app.see("This film's file is missing", { ms: 4000 }); assert.match((await app.text()).join(' '), /moved or deleted, or its drive isn't connected/); assert.equal(await app.find("Can't play this"), undefined)
    // The drive is back.
    writeFileSync(f, readFileSync(`${MEDIA}/movies/Blue Reef (2021)/Blue Reef (2021).mp4`)); await app.click('Try again', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves(); await app.click('Back', 'button')
  } finally { await api.del('/Library/VirtualFolders?name=Lost&refreshLibrary=true') }
})
scenario('APP-1990 a film starts automatically when the server returns', async () => {
  await home(); await film('Red Tide'); door.lost = true; await app.click('Play', 'button')
  const message = await app.see('Reconnecting…', { ms: 20000 }), { width, height } = await app.size()
  near(message.x + message.w / 2, width / 2, 24, 'reconnection status')
  assert.ok(Math.abs(message.y + message.h / 2 - height / 2) < height / 6)
  door.mend(); await app.see('Pause', { role: 'button', ms: 20000 }); await shows('Red Tide'); await moves()
  await app.gone('Reconnecting…')
  assert.equal(await app.find("Can't play this"), undefined)
})
scenario('APP-1991 a list that did not come is not passed over', async () => {
  door.loses = /\/Items\/Latest/; await home(); await app.see('Movies', { role: 'button' })
  await app.see("Can't reach the server", { ms: 20000 })
  // Delay the automatic check to observe the missing row.
  door.holdReply = /\/System\/Info\/Public/
  await until('the check for the server', () => door.queue.length, 10000)
  await app.see("Can't reach the server"); assert.equal(await app.find('Recently added'), undefined)
  const n = door.log.length
  door.mend(); door.open(); await app.see('Recently added', { role: 'heading' }); await app.gone("Can't reach the server")
  assert.ok(door.log.slice(n).some(l => /\/Items\/Latest/.test(l)))
})
/// Whether there are light words in the bar at the bottom, against a dark blue film.
const words = async () => {
  const { height } = await app.size(), f = join(person.home, 'bar.png'), { execFileSync } = await import('node:child_process'); await app.screenshot(f)
  return execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=iw:120:0:${height - 120},format=gray`, '-frames:v', '1', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 }).some(p => p > 150)
}
scenario('APP-29 the controls get out of the way', async () => {
  await home(); await play('Long Drift'); await shows('Long Drift')
  await until('the controls to go', async () => !(await words()), 8000); for (const n of ['Pause', 'Position', 'Back']) await app.see(n)
  await app.key('right'); await until('the controls to return', words, 2000)
  await until('the controls to go again', async () => !(await words()), 8000)
  if (CLIENT === 'native') { await app.key('m'); await until('M to restore the controls', words, 2000) }
})

// Jellyfin makes previews ahead of time, only for libraries that ask for them.
async function makePreviews(ready) {
  const task = (await api.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshTrickplayImages')
  assert.equal((await api.post(`/ScheduledTasks/Running/${task.Id}`)).status, 204)
  await until('the previews', ready)
}
/// Plays a film that is red for 40 s, then green and then blue, and holds it in the red part. `most` seconds of it, if less.
const striped = async (fn, most = 120, before = () => {}) => {
  const { execFileSync } = await import('node:child_process'), dir = join(person.home, 'striped'), name = 'Striped (2002)', f = join(person.home, 'line.png'); mkdirSync(join(dir, name), { recursive: true })
  const part = c => ['-f', 'lavfi', '-t', `${Math.min(most, 40)}`, '-i', `color=${c}:size=320x180:rate=5`], all = most < 120 ? ['red'] : ['red', 'lime', 'blue']
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...all.flatMap(part), '-filter_complex', `concat=n=${all.length}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-pix_fmt', 'yuv420p', join(dir, name, `${name}.mp4`)])
  const jellyfin = TARGET === 'jellyfin'
  assert.equal((await (jellyfin ? api.post('/Library/VirtualFolders?name=Stripes&collectionType=movies&refreshLibrary=false', { LibraryOptions: { EnableRealtimeMonitor: false, EnableTrickplayImageExtraction: true, PathInfos: [{ Path: dir }], TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: [] }] } }) : addLibrary(api, 'Stripes', 'movies', dir))).status, 204)
  try {
    const one = async () => (await api.movies()).Items.find(i => plain(i.Name) === 'Striped' && i.RunTimeTicks > 0); await scan(api, 'Striped', one)
    if (jellyfin && most === 120) await makePreviews(async () => Object.keys((await api.item((await one()).Id)).Trickplay ?? {}).length > 0)
    before()
    const from = door.log.length; await home(); await library('Stripes'); await app.click('Striped', 'button'); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 })
    const red = c => c.r > 150 && c.g < 90 && c.b < 90; await until('the red part', async () => red(await app.picture()), 20000); await moves(); await app.click('Pause', 'button'); await app.see('Play', { role: 'button' })
    const bar = await app.see('Position'), at = s => ({ x: bar.x + 7 + (bar.w - 14) * s / most, y: bar.y + bar.h / 2 })
    // The colours of a small box right above a place on the line.
    const above = async s => { await app.screenshot(f); const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=40:20:${Math.round(at(s).x) - 20}:${Math.round(bar.y) - 90},scale=1:1:flags=area,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-']); return { r, g, b } }
    const green = async s => { const c = await above(s); return c.g > 150 && c.r < 90 && c.b < 90 }, blue = async s => { const c = await above(s); return c.b > 150 && c.r < 90 && c.g < 90 }
    await fn({ at, above, green, blue, red, bar, sheets: () => door.log.slice(from).filter(l => /Trickplay/.test(l)).length })
  } finally { door.open(); await api.del('/Library/VirtualFolders?name=Stripes&refreshLibrary=true') }
}
/// Whether what is right before these words is dark, over a film with a strong colour.
const boxed = async words => {
  const { x, y, h } = await app.see(words), f = join(person.home, 'box.png'), { execFileSync } = await import('node:child_process'); await app.screenshot(f)
  const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=4:4:${Math.round(x) - 7}:${Math.round(y + h / 2) - 2},scale=1:1:flags=area,format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'])
  assert.ok(Math.max(r, g, b) < 100, `before "${words}" it is ${r},${g},${b}`)
}
scenario('APP-760 dragging the slider shows the film at that place', () => striped(async ({ at, green, blue, red, sheets, bar }) => {
  assert.ok(bar.h >= 40, `the time line only hears presses over ${bar.h} points`)
  await app.hold(at(2), at(30), at(60)); await until('a green preview', () => green(60), 10000)
  for (const second of [1, 118]) {
    await app.pull(at(second + 0.5))
    await until(`the slider to show ${second} s near the edge`, async () => await app.position() === second, 2000)
  }
  await app.pull(at(100)); await until('a blue preview', () => blue(100), 2000)
  assert.ok(red(await app.picture()), 'the film stays where it was'); assert.equal(sheets(), 1, 'one sheet is enough')
  await app.release(); await until('the jump', async () => Math.abs(await app.position() - 100) <= 2, 5000); await until('the preview to go', async () => !(await green(60)), 3000)
  for (const [to, dy] of [[50, -18], [20, 18]]) {
    const { x, y } = at(to); await app.clickAt(x, y + dy)
    await until('a jump from the edge of the band', async () => Math.abs(await app.position() - to) <= 2, 5000)
    await app.see('Play', { role: 'button' })
  }
}))
scenario('APP-1690 APP-1693 pointing at the time line shows the film at that place', () => striped(async ({ at, above, green, blue, red, bar }) => {
  const was = await app.position(); await app.pull(at(60.5)); await until('a green preview', () => green(60), 10000); await boxed('1:00')
  await app.pull(at(100.5)); await until('a blue preview', () => blue(100), 2000); assert.ok(await app.find('1:40')); assert.ok(!(await green(60)))
  const { x, y, w, h } = await app.find('Position'); assert.deepEqual([x, y, w, h], [bar.x, bar.y, bar.w, bar.h], 'nothing moves'); assert.equal(await app.position(), was); assert.ok(red(await app.picture()))
  await app.pull({ x: at(100).x, y: 300 }); await until('the preview to go', async () => red(await above(100)), 3000); await app.gone('1:40', 2000)
}))
scenario('APP-1691 jumping with the keys shows where to', () => striped(async ({ green }) => {
  await app.pull({ x: 640, y: 200 }); const was = await app.position(); for (let n = 0; n < 5; n++) await app.key('right'); await until('the jump', async () => Math.abs(await app.position() - was - 50) <= 2, 5000)
  await until('a green preview', () => green(was + 50), 10000)
}))
scenario('APP-1692 the time alone until there is a picture, and pictures that are asked for early', async () => {
  await striped(async ({ at, above, green, red, bar, sheets }) => {
    // The sheet around the start has been asked for already, and is held back here.
    await until('the sheet to be asked for', () => sheets() === 1, 5000); await app.pull(at(60.5)); await app.see('1:00'); assert.ok(red(await above(60)), 'no empty box')
    const time = await app.find('1:00'); door.open(); await until('a green preview', () => green(60), 10000)
    const now = await app.find('1:00'); near(now.x + now.w / 2, time.x + time.w / 2, 1, 'the time stays, across'); near(now.y, time.y, 1, 'the time stays, down'); assert.equal((await app.find('Position')).y, bar.y); assert.equal(sheets(), 1)
  }, 120, () => door.hold(/Trickplay/))
})
scenario('APP-12205 films that are only looked into, while the server still makes their previews', async () => {
  const films = ['Long Drift', 'Deep Trench']
  if (TARGET === 'jellyfin') {
    const { ItemId, LibraryOptions } = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Movies')
    const set = async options => assert.equal((await api.post('/Library/VirtualFolders/LibraryOptions', { Id: ItemId, LibraryOptions: options })).status, 204)
    await set({ ...LibraryOptions, EnableTrickplayImageExtraction: true })
    try {
      await makePreviews(async () => {
        const all = (await api.movies('fields=Trickplay')).Items
        return films.every(name => all.some(i => plain(i.Name) === name && Object.keys(i.Trickplay ?? {}).length))
      })
    } finally { await set(LibraryOptions) }
  }
  await home(); const from = door.log.length, sheets = () => door.log.slice(from).filter(l => /Trickplay/.test(l)).length; door.hold(/Trickplay/); await library('Movies')
  // More of them than the app, or a browser, asks for at the same time.
  for (let n = 0; n < (CLIENT === 'web' ? 7 : 5); n++) {
    await app.click(films[n % 2], 'button'); await app.click('Play', 'button'); await until('the previews to be asked for', () => sheets() > n, 6000)
    await app.key('escape'); await app.see('Play', { role: 'button' }); await app.key('escape'); await app.see('Movies', { role: 'heading' })
  }
  await app.click('Red Tide', 'button'); await app.see('Red Tide', { role: 'heading' }); await app.click('Play', 'button'); await shows('Red Tide', 5000); await moves()
})
scenario('APP-1692 a film without pictures shows the time', () => striped(async ({ at, above, red, sheets }) => {
  await app.pull(at(5.5)); await app.see('0:05'); await sleep(500); assert.ok(red(await above(5))); assert.equal(sheets(), 0)
}, 9))

// --- using it ---------------------------------------------------------------------------------
/// Tabs until `name` has the focus. Without a window, Firefox has nothing of its own after the last
/// control, so the Tab key stays there. Then this goes back the other way.
const tabTo = async name => {
  const current = async () => (await app.controls()).find(c => c.focused)
  let key = 'tab', was
  for (let i = 0; i < 60; i++) {
    const c = await current(), at = JSON.stringify(c)
    if (c?.name === name) return c
    if (at && at === was) key = 'shift+tab'
    was = at; await app.key(key)
    // The browser moves focus with the key. The native app publishes its tree later.
    if (CLIENT === 'native') await until('Tab to move the focus', async () => {
      const next = await current()
      return next && (next.name !== c?.name || next.role !== c?.role)
    }, 3000)
  }
  assert.fail(`60 presses of Tab never reached "${name}"`)
}
scenario('APP-30 the keyboard is enough', async () => {
  await tabTo('Name'); await app.type(USER); await tabTo('Password'); await app.type(PASS); await app.key('enter')
  await app.see('Movies', { role: 'button' }); const c = await tabTo('Movies'), a = join(person.home, 'focus.png'), b = join(person.home, 'moved.png')
  await app.screenshot(a); await app.key('tab')
  const { execFileSync } = await import('node:child_process'), pad = 6
  const crop = f => execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=${Math.floor(c.w + 2 * pad)}:${Math.floor(c.h + 2 * pad)}:${Math.max(0, Math.floor(c.x - pad))}:${Math.max(0, Math.floor(c.y - pad))},format=rgb24`, '-frames:v', '1', '-f', 'rawvideo', '-'])
  const selected = crop(a)
  await until('Movies to look different after losing focus', async () => {
    const button = await app.find('Movies', 'button')
    if (!button || button.focused) return false
    await app.screenshot(b)
    return !selected.equals(crop(b))
  }, 3000)
  // Home shows it too, so first be sure that this is the library.
  await tabTo('Movies'); await app.key('enter'); await app.see('Movies', { role: 'heading' }); await app.see('Red Tide', { role: 'button' }); const card = await tabTo('Red Tide')
  // A poster covers what is behind it, so its edge has to light up.
  await until('a light edge around the poster', async () => { await app.screenshot(b); return execFileSync('ffmpeg', ['-v', 'error', '-i', b, '-vf', `crop=1:40:${Math.round(card.x + 1)}:${Math.round(card.y + card.h / 2)},scale=1:1:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])[0] > 200 }, 3000)
  await app.key('enter')
  await app.see('Play', { role: 'button' }); await tabTo('Play'); await app.key('enter'); await app.see('Pause', { role: 'button', ms: 20000 }); await shows('Red Tide')
})
scenario('APP-31 every control has a name and a role', async () => {
  const check = async where => { const all = await app.controls(); assert.ok(all.length > 0, where); for (const c of all) assert.ok(c.role && c.name, `${where}: ${JSON.stringify(c)}`) }
  await app.see('Name'); await check('sign-in'); await home(); await app.see('Recently added'); await check('home')
  await film('Red Tide'); await check('film'); await app.click('Play', 'button'); await app.see('Pause', { ms: 20000 }); await check('player')
})
scenario('APP-32 nothing is out of reach at any size', async () => {
  const check = async (names, where) => {
    const { width, height } = await app.size()
    for (const n of names) { const c = await app.see(n); assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= width + 1 && c.y + c.h <= height + 1, `${where}, ${width}x${height}: "${n}" is at ${c.x},${c.y} and ${c.w}x${c.h}`) }
  }
  // A window can't be smaller than the first. A phone is, upright and on its side.
  const sizes = [[480, 640], [800, 600], [1920, 1080], ...CLIENT === 'web' ? [[360, 640], [740, 360]] : []]
  for (const s of sizes) {
    await app.resize(...s); await check(['Name', 'Password', 'Sign in'], 'sign-in')
    const go = await app.see('Sign in', { role: 'button' })
    assert.ok(Math.abs(go.x + go.w / 2 - s[0] / 2) <= 1, `sign-in centered at ${s[0]}`)
  }
  await home(); for (const s of sizes) { await app.resize(...s); await check(['Movies', 'Shows', 'Search', 'Settings'], 'home') }
  await settings(); for (const s of sizes) { await app.resize(...s); await check(['Change password', 'Sign out', 'Users', 'Add library', 'Plugins'], 'settings') }
  await app.click('Back', 'button')
  await film('Long Drift'); for (const s of sizes) { await app.resize(...s); await check(['Back', 'Play', 'Mark watched', 'Favourite', 'Add to a list'], 'film') }
  if (CLIENT === 'web') {
    await app.resize(568, 320); await check(['Play', 'Mark watched', 'Favourite', 'Add to a list'], 'film in landscape')
    await app.resize(...sizes.at(-1))
  }
  await app.click('Play', 'button'); await app.see('Pause', { ms: 20000 })
  const playerSizes = CLIENT === 'web' ? [...sizes, [280, 520], [320, 568], [568, 320]] : sizes
  for (const s of playerSizes) {
    await app.resize(...s)
    await check(['Back', 'Back 10 seconds', 'Forward 10 seconds', 'Subtitles', 'Full screen', 'Position', 'Mute', 'Volume', 'Speed'], 'player')
    const buttons = (await app.controls()).filter(b => b.role === 'button' || b.role === 'slider')
    for (const [i, b] of buttons.entries()) for (const c of buttons.slice(0, i)) {
      assert.ok(b.x + b.w <= c.x || c.x + c.w <= b.x || b.y + b.h <= c.y || c.y + c.h <= b.y, `${s.join('x')}: ${b.name} overlaps ${c.name}`)
    }
  }
})

// --- habits -----------------------------------------------------------------------------------
/// Waits until the box called `name` can be typed in.
const ready = name => until(`the focus in ${name}`, async () => (await app.find(name, 'textbox'))?.focused, 5000)
scenario('APP-58 signing in takes only typing and Enter', async () => {
  const from = door.log.length
  // The native client was just given its server.
  if (CLIENT === 'native') await app.key('enter')
  await ready('Name'); await app.type(USER); await app.key('enter'); await ready('Password'); assert.ok(!door.log.slice(from).some(l => /AuthenticateByName/.test(l)))
  await app.type('wrong'); await app.key('enter'); await app.see('Wrong name or password'); await ready('Password')
  await app.type(PASS); await app.key('enter'); await app.see('Movies', { role: 'button' })
  await out(); await app.see('Sign in', { role: 'button' }); await ready('Password')
})
scenario('APP-59 an ended sign-in goes on where it was, for the same person', async () => {
  const pass = 'Guppy-Pass', made = await api.post('/Users/New', { Name: 'guppy', Password: pass }); assert.equal(made.status, 200)
  try {
    const end = async () => { assert.equal((await api.post(`/Users/Password?userId=${made.json.Id}`, { NewPw: pass })).status, 204); await app.click('Mark watched', 'button'); await app.see('Please sign in again') }
    await signIn('guppy', pass); await app.see('Movies', { role: 'button' }); await film('Red Tide'); await end()
    await ready('Password'); await app.type(pass); await app.key('enter'); await app.see('Red Tide', { role: 'heading' })
    await app.click('Back', 'button'); await app.see('Movies', { role: 'heading' }); await app.click('Red Tide', 'button'); await app.see('Play', { role: 'button' }); await end()
    await signIn(); await app.see('Home', { role: 'heading' })
  } finally { await api.del(`/Users/${made.json.Id}`) }
})

scenario('APP-1220 the keys and the click that people know from other players', async () => {
  await home(); await play('Long Drift'); await moves()
  for (const act of [() => app.key('k'), () => app.clickAt(640, 300)]) {
    await act(); await app.see('Play', { role: 'button' }); await act(); await app.see('Pause', { role: 'button' })
    // Two clicks this close would be a double click.
    await sleep(600)
  }
  const jump = async (key, by) => { const a = await app.position(); await app.key(key); await until(`a jump of ${by} s`, async () => Math.abs((await app.position()) - a - by) <= 2, 6000) }
  await jump('l', 10); await jump('j', -10); await moves()
  // Pressing the film doesn't make it a stop for the Tab key. In a browser, the page itself is one after the last control.
  if (CLIENT === 'native') for (const key of ['tab', 'shift+tab']) {
    const all = []
    for (let i = 0; i < 8; i++) {
      const was = await focused()
      await app.key(key)
      // X11 can return before the app publishes the new focus. Wait for this one press before sending the next.
      const now = await until(`${key} to move from ${was?.name ?? 'the film'}`, async () => {
        const next = await focused()
        return next && (next.name !== was?.name || next.role !== was?.role) && next
      }, 3000)
      all.push(now.name)
    }
    assert.ok(all.every(Boolean) && all.includes('Back') && all.includes('Forward 10 seconds'), `${key}: ${all.map(n => n ?? '(nothing)').join(', ')}`)
  }
  if (CLIENT === 'web') {
    await app.resize(390, 350); await app.key('?')
    const title = await app.see('Keyboard shortcuts')
    const x = title.x + title.w / 2, y = title.y + title.h / 2
    await app.touch([{ x, y }, { x, y: y - 100 }])
    await until('the end of the shortcuts', async () => (await app.find('? or Esc    Close shortcuts'))?.y < y + 30, 3000)
  }
})
scenario('APP-1223 the volume stays as it was', async () => {
  const level = async () => (await app.see('Volume', { role: 'slider' })).value, is = want => until(`the volume at ${want}`, async () => await level() === want, 3000)
  // What the browser really plays. The native client's ffmpeg can't be asked.
  const heard = async want => { if (CLIENT === 'web') await until(`${want} to be heard`, async () => Math.abs(await app.page.evaluate(() => document.querySelector('video').volume) - want) < 0.001, 1000) }
  await home(); await play('Long Drift'); await is('100%'); for (let i = 0; i < 6; i++) await app.key('down')
  await is('70%'); await heard(0.7)
  if (CLIENT === 'web') {
    await app.page.mouse.move(640, 300)
    await app.page.mouse.wheel(0, 28); await app.page.mouse.wheel(0, -46)
    await is('75%'); await app.key('down'); await is('70%')
  }
  await app.key('up'); await is('75%'); await app.key('m'); await is('0%'); await heard(0); await app.click('Unmute', 'button'); await is('75%'); await heard(0.75)
  const c = await app.find('Volume'); await app.clickAt(c.x + c.w / 2, c.y + c.h / 2); await is('50%'); await app.click('Mute', 'button'); await is('0%')
  app = await person.reopen(); await app.see('Movies', { role: 'button' }); await play('Red Tide'); await is('50%'); await heard(0.5)
})
scenario('APP-1224 subtitles that were on are on again', async () => {
  await home(); await play('Deep Trench'); await app.see('Subtitles', { role: 'button' }); await app.key('c'); await app.see('Hello from the trench', { ms: 8000 }); await backToLibrary('Movies')
  // A press where the button would be on a film without words can't turn off the preference.
  await app.click('Red Tide', 'button'); await app.click('Play', 'button'); await shows('Red Tide')
  const cc = await app.see('Subtitles', { role: 'button' }); assert.ok(cc.disabled)
  await app.clickAt(cc.x + cc.w / 2, cc.y + cc.h / 2); await app.see('Pause', { role: 'button' })
  await backToLibrary('Movies')
  await app.click('Deep Trench', 'button')
  await app.click('Play', 'button'); await app.see('Hello from the trench', { ms: 20000 })
  // The server is slow with the news that they are off. It hears that the film was left only after that, or a Jellyfin writes the old choice last.
  const n = door.log.length, told = () => door.log.slice(n).filter(l => l.startsWith('POST /Sessions/Playing/')).map(l => l.split('/').at(-1)); door.holdReply = /Playing.Progress/
  await chooseSubtitle('Off'); await app.gone('Hello from the trench', 2000); await app.click('Back', 'button'); await app.see('Play', { role: 'button' }); await sleep(300) // sleep: nothing may come
  assert.equal(told().at(-1), 'Progress'); for (const answer of door.queue.splice(0)) answer(); await until('the server to hear that it was left', () => told().at(-1) === 'Stopped', 3000)
  await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 })
  // Deep Trench has words at 1–3 s and 5–7 s. Check the same screen for the time and the words.
  let first = false, subtitle
  await until('both subtitle cues with the words turned off', async () => {
    const all = await app.controls()
    subtitle = all.find(c => c.name === 'Hello from the trench' || c.name === 'Still going down')
    if (subtitle) return true
    const at = all.find(c => c.name === 'Position')?.value
    if (at === '0:02') first = true
    return first && at === '0:06'
  }, 9000)
  assert.equal(subtitle, undefined)
  if (CLIENT === 'web') return
  // Closing the window at once waits a moment for that too.
  await app.click('Back', 'button'); await app.click('Play', 'button'); await app.see('Subtitles', { role: 'button' }); const m = door.log.length, heard = () => door.log.slice(m).filter(l => l.startsWith('POST /Sessions/Playing')).map(l => l.split('/').at(-1))
  await moves(); door.holdReply = /Playing.Progress/; await app.key('c'); await until('the news', () => heard().at(-1) === 'Progress', 3000)
  const closed = person.reopen(); await sleep(200); assert.equal(heard().at(-1), 'Progress'); for (const answer of door.queue.splice(0)) answer(); app = await closed; assert.equal(heard().at(-1), 'Stopped') // sleep: nothing may come
})
scenario('APP-1225 the desktop knows what plays, and its keys work', async () => {
  await home(); assert.equal(await app.outside(), undefined); await play('Red Tide'); await moves()
  const is = (what, ok) => until(what, async () => { const o = await app.outside(); return o && ok(o) }, 5000)
  const o = await app.outside(); assert.equal(o.title, 'Red Tide'); assert.equal(o.going, true); near(o.length, 20, 0.5, 'the length'); near(o.at, await app.position(), 2, 'the place')
  const art = await fetch(o.poster); assert.equal(art.status, 200); assert.match(art.headers.get('content-type'), /^image/)
  await app.press('toggle'); await app.see('Play', { role: 'button' }); await is('a pause', o => !o.going); await app.press('toggle'); await app.see('Pause', { role: 'button' }); await is('it to go on', o => o.going)
  await app.press('seek', 5); await until('5 s', async () => Math.abs(await app.position() - 5) <= 1.5, 4000); await app.press('skip', 10); await until('15 s', async () => await app.position() >= 14, 4000); await is('the jump', o => o.at >= 14)
  // Jellyfin counts so short a film as watched by now (DIFF-10).
  await app.press('stop'); await until('the page', async () => await app.find('Mark watched', 'button') ?? await app.find('Mark unwatched', 'button'), 10000); await until('no film', async () => !(await app.outside()), 5000)
})
scenario('APP-1226 a lost place comes back', async () => {
  const { Id } = await movie('Long Drift'), at = async () => { const s = await api.state(Id); return [s.Played, Math.round(s.PlaybackPositionTicks / 1e7)] }
  await api.watchTo(Id, 100); await home(); await film('Long Drift'); await app.see('Resume from 1:40', { role: 'button' }); assert.equal(await app.find('Undo'), undefined)
  const box = name => app.see(name, { role: 'button' }).then(b => [b.x, b.y, b.w, b.h].map(Math.round))
  // At this width the confirmation takes two lines. It must still replace the progress bar in place.
  const narrow = async (first, second) => {
    await app.resize(276, 520)
    const buttons = [await box(first), await box(second), await box('Add to a list')]
    await app.resize(390, 844)
    return buttons
  }
  const small = CLIENT === 'web' ? await narrow('Resume from 1:40', 'Play') : null
  const resume = await box('Resume from 1:40'), play = await box('Play'), mark = await box('Mark watched')
  await app.click('Mark watched', 'button'); await app.see('Marked as watched. You were at 1:40.'); await until('the server to have it', async () => (await at())[0])
  assert.deepEqual(await box('Play'), resume); assert.deepEqual(await box('Undo'), play); assert.deepEqual(await box('Mark unwatched'), mark)
  if (small) assert.deepEqual(await narrow('Play', 'Undo'), small)
  await app.click('Undo', 'button'); await app.see('Resume from 1:40', { role: 'button', ms: 1500 }); await app.see('Mark watched', { role: 'button' }); await until('the place on the server', async () => (await at()).join() === 'false,100'); assert.equal(await app.find('Undo'), undefined)
  if (CLIENT === 'web') await app.resize(1280, 720)
  door.loses = /UserPlayedItems/
  await app.click('Mark watched', 'button'); await app.see("Can't reach the server")
  assert.ok(await app.find('Resume from 1:40', 'button')); door.mend()
  await app.click('Try again', 'button'); await app.see('Undo', { role: 'button' })
  await until('the retry to mark it watched', async () => (await at())[0])
  await app.click('Undo', 'button'); await until('the place after retry', async () => (await at()).join() === 'false,100')
  // "Play" where "Resume" was meant.
  await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await moves(); await app.click('Back', 'button'); await app.see('Started from the beginning. You were at 1:40.')
  if (CLIENT === 'web') {
    for (const [w, h] of [[360, 640], [320, 568]]) {
      await app.resize(w, h); const u = await app.see('Undo')
      assert.ok(u.x >= 0 && u.y >= 0 && u.x + u.w <= w && u.y + u.h <= h, `on a phone "Undo" ends at ${u.x + u.w},${u.y + u.h}`)
    }
    await app.resize(1280, 720)
  }
  await app.click('Undo', 'button'); await app.gone('Undo'); await app.see('Resume from 1:40', { role: 'button' })
  // Closing at once doesn't lose it again.
  app = await person.reopen(); await app.see('Continue watching', { role: 'heading' }); assert.equal((await at()).join(), 'false,100')
  // It is only there until the page is left.
  await film('Long Drift'); await app.click('Mark watched', 'button'); await app.see('Undo', { role: 'button' }); await app.click('Back', 'button'); await app.click('Long Drift', 'button'); await app.see('Mark unwatched', { role: 'button' }); assert.equal(await app.find('Undo'), undefined)
})
scenario('APP-1227 words get the room they need', async () => {
  // The same number of letters, so whoever only counts them makes both alike.
  const names = ['WWWWWW', 'iiiiii'], dir = join(person.home, 'nothing'); mkdirSync(dir)
  try {
    for (const n of names) assert.equal((await addLibrary(api, n, 'movies', dir)).status, 204)
    await home(); app = await person.reopen(); const widths = []
    for (const n of names) { await app.see(n, { role: 'button' }); const button = (await app.find(n, 'button')).w; await app.click(n, 'button'); const h = await app.see(n, { role: 'heading' }); widths.push([button, h.w, h.h]); await app.click('Back', 'button') }
    const [[wide, title, high], [narrow, thin, low]] = widths; near(low, high, 1, 'one line is as high as another:')
    assert.ok(wide - narrow > 30, `buttons of ${wide} and ${narrow}`); assert.ok(title > 2 * thin, `headings of ${title} and ${thin}`)
  } finally { for (const n of names) await api.del(`/Library/VirtualFolders?name=${n}&refreshLibrary=false`) }
})
scenario('APP-1228 words in any writing', async () => {
  const has = c => execFileSync('fc-list', [`:charset=${c.codePointAt(0).toString(16)}`]).length > 0
  // Letters that have no font are all drawn as the same box, so two of a kind that look different are really there.
  const pairs = [['日日日', '龍龍龍'], ['가가가', '뷁뷁뷁'], ['ठठठ', 'झझझ'], ['ดดด', 'ฌฌฌ']].filter(p => p.every(n => has(n))); if (!pairs.length) return console.log('APP-1228: no font here has such letters, so nothing was compared')
  const dir = join(person.home, 'nothing'); mkdirSync(dir)
  try {
    for (const n of pairs.flat()) assert.equal((await addLibrary(api, n, 'movies', dir)).status, 204)
    await home(); app = await person.reopen(); await app.see(pairs.flat().at(-1), { role: 'button' }); await sleep(500)
    const shot = join(person.home, 'letters.png'); await app.screenshot(shot)
    // A letter in the middle, on dark, as shades of grey.
    const look = async n => { const b = await app.find(n, 'button'); return execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', shot, '-vf', `crop=16:22:${Math.round(b.x + b.w / 2 - 8)}:${Math.round(b.y + 5)},format=gray`, '-f', 'rawvideo', '-']) }
    for (const [one, other] of pairs) { const a = await look(one), b = await look(other), off = a.reduce((n, x, i) => n + (Math.abs(x - b[i]) > 60 ? 1 : 0), 0); assert.ok(off > 20, `${one} and ${other} look the same (${off} dots differ)`) }
  } finally { for (const n of pairs.flat()) await api.del(`/Library/VirtualFolders?name=${encodeURIComponent(n)}&refreshLibrary=false`) }
})
scenario('APP-1229 faster and slower', async () => {
  const is = want => until(`the speed at ${want}`, async () => (await app.see('Speed', { role: 'button' })).value === want, 3000)
  const pace = async () => {
    await moves()
    const from = await app.position(), t = performance.now()
    // sleep: the position shows whole seconds. Measure three seconds even at half speed.
    await sleep(3000)
    return (await app.position() - from) / ((performance.now() - t) / 1000)
  }
  await home(); await play('Long Drift'); await moves(); await is('1×'); await app.click('Speed', 'button')
  await until('focus on the current speed', async () => (await focused())?.name === '1× Normal', 3000)
  for (let i = 0; i < 4; i++) await app.key('down')
  await until('focus on the last speed', async () => (await focused())?.name === '2×', 3000)
  await app.resize(480, 500); await app.key('enter'); await is('2×')
  if (CLIENT === 'web') {
    // A small phone shows only some of them. A finger brings the others, and still moves the film beside the list.
    await app.resize(1280, 720); await app.click('Speed', 'button'); await app.resize(320, 300)
    const last = await until('the last speed', () => app.find('2×', 'button'), 3000)
    for (let n = 0; n < 2; n++) await app.touch([{ x: last.x + last.w / 2, y: last.y + 10 }, { x: last.x + last.w / 2, y: last.y + 210 }], 150)
    await until('the first speed under the finger', () => app.find('0.5×', 'button'), 2000)
    const bar = await app.see('Position'), from = await app.position()
    await app.touch([{ x: bar.x + bar.w / 4, y: bar.y + bar.h / 2 }, { x: bar.x + bar.w * 3 / 4, y: bar.y + bar.h / 2 }], 150)
    await until('the film to follow the finger', async () => (await app.position()) > from + 20, 3000)
    await app.key('escape')
  }
  await app.resize(1280, 720); await app.click('Speed', 'button'); await app.click('1.25×', 'button'); await is('1.25×'); for (const k of [']', '>', ']']) await app.key(k)
  await is('2×'); await app.key(']'); await is('2×'); near(await pace(), 2, 0.4, 'twice as fast is')
  await app.key('right'); await moves(); await is('2×')
  if (CLIENT === 'web') assert.deepEqual(await app.page.evaluate(() => { const v = document.querySelector('video'); return [v.playbackRate, v.preservesPitch] }), [2, true])
  // Choose the slowest, also while it is paused.
  await app.click('Pause', 'button'); await app.see('Play', { role: 'button' })
  await app.click('Speed', 'button'); await app.see('2×', { role: 'button' }); await app.key('left')
  await until('the first arrow moves from the current speed while paused', async () => (await focused())?.name === '1.75×', 3000)
  await app.click('0.5×', 'button'); await is('0.5×')
  await tabTo('Speed')
  for (const key of ['escape', 'enter']) {
    await app.key('enter'); await until('the chosen speed', async () => (await focused())?.name === '0.5×', 3000)
    await app.key(key); await until('focus back on Speed', async () => (await focused())?.name === 'Speed', 3000)
  }
  await app.click('Play', 'button'); near(await pace(), 0.5, 0.3, 'half as fast is'); await app.key('<'); await is('0.5×')
  await app.key('>'); await is('0.75×'); app = await person.reopen(); await app.see('Movies', { role: 'button' }); await play('Deep Trench'); await is('0.75×'); near(await pace(), 0.75, 0.3, 'the next film is')
})
scenario('APP-12200 APP-12201 nothing disturbs a film', async () => {
  if (CLIENT === 'native') {
    const saver = await screenSaver(join(person.home, 'bus')), on = async want => until(`the screen to ${want ? 'stay on' : 'be left alone'}`, async () => saver.held.size === (want ? 1 : 0), 3000)
    // sleep: nothing may be asked for before a film plays
    await home(); await film('Long Drift'); await sleep(300); assert.equal(saver.asked, 0); await app.click('Play', 'button'); await app.see('Pause', { role: 'button', ms: 20000 }); await on(true); await moves(); assert.deepEqual([...saver.held.values()], ['Peebee'])
    await app.key('space'); await on(false); await app.key('space'); await on(true); await app.key('right'); await moves(); await on(true); assert.equal(saver.asked, 2)
    // Pressed twice so fast that the first answer is still on its way.
    // sleep: three quick presses have to settle, and nothing says when
    await app.key('space'); await app.key('space'); await app.key('space'); await sleep(500); await on(false); await app.key('space'); await on(true); await app.click('Back', 'button'); await on(false); saver.close()
  } else {
    const pointer = () => app.page.evaluate(() => { return getComputedStyle(document.elementFromPoint(410, 305)).cursor })
    // sleep: the pointer must still be there a moment later
    await home(); await play('Long Drift'); await app.page.mouse.move(400, 300); await sleep(200); assert.notEqual(await pointer(), 'none')
    await until('the pointer to go', async () => await pointer() === 'none', 6000); await app.page.mouse.move(420, 310); await until('the pointer to come back', async () => await pointer() !== 'none', 1000)
    await until('the pointer to go again', async () => await pointer() === 'none', 6000); await app.key('escape'); await app.see('Mark watched', { role: 'button' }); assert.notEqual(await pointer(), 'none')
  }
})
scenario('APP-12202 a window like any other', async () => {
  if (CLIENT !== 'native') return // A browser's window is the browser's.
  const size = async () => { const { width, height } = await app.size(); return `${width}x${height}` }, gone = () => until('the window to close', async () => app.proc.exitCode === 0, 5000)
  await home()
  await app.fill('Search', 'Long Drift'); await app.key('alt+Left'); await app.type('x')
  await until('Alt+Left edits a word without leaving Search', async () => (await app.find('Search', 'textbox'))?.value === 'Long xDrift', 3000)
  await app.key('escape'); await app.resize(1000, 640); app = await person.reopen(true); await app.see('Movies', { role: 'button' }); assert.equal(await size(), '1000x640')
  // A film that filled the screen doesn't make it larger.
  await app.resize(1100, 680); await app.manage(); await play('Long Drift'); await app.key('f'); await until('a full screen', () => app.full()); await app.key('ctrl+w'); await gone()
  app = await person.reopen(true); await app.see('Movies', { role: 'button' }); assert.equal(await size(), '1100x680')
  await film('Long Drift'); await app.key('alt+Left'); await app.gone('Mark watched'); await app.see('Long Drift', { role: 'button' }); await app.key('ctrl+q'); await gone(); app = await person.reopen()
})
scenario('APP-12203 a very large library', async () => {
  const met = door.met; await home(); await app.resize(480, 480)
  // Even End pressed before the first reply should reach the last film.
  const from = door.log.length; door.grows = /[?&]parentId=/; door.hold(door.grows)
  await library('Movies'); await until('the list request', () => door.queue.length > 0, 5000)
  await app.key('end'); door.open()
  const { height } = await app.size()
  await until('the last film in view', async () => { const c = await app.find('Red Tide', 'button'); return c && c.y >= 0 && c.y < height / 2 && c.y + c.h <= height + 1 }, 20000)
  const lists = door.log.slice(from).filter(l => door.grows.test(l))
  assert.equal(lists.length, 1)
  assert.match(lists[0], /[?&]limit=[1-9]\d*\b/i)
  await app.click('Red Tide', 'button'); await app.see('Play', { role: 'button' }); assert.ok(door.packed); assert.ok(door.met - met <= 8, `${door.met - met} connections`)
  // Home can show saved lists before the first connection is used again.
  if (CLIENT === 'native') {
    door.first = null
    app = await person.reopen(); await app.see('Movies', { role: 'button' })
    const next = await until('another request on the first connection', () => door.first?.[1], 5000)
    assert.equal(door.first[0], '/System/Info/Public')
    const homePaths = ['/UserViews', '/Peebee/Report', '/UserItems/Resume', '/Shows/NextUp', '/Items/Latest', '/Items', '/UserImage']
    assert.ok(homePaths.includes(next) || /^\/Items\/[^/]+\/Images\/Primary$/.test(next), next)
  }
})
scenario('APP-12204 posters are kept for the next start', async () => {
  const posters = from => door.log.slice(from).filter(l => /Images.Primary/.test(l)).length, start = door.log.length
  const red = async () => { await film('Red Tide'); await app.see('Poster of Red Tide', { role: 'img' }) }
  await home(); await red(); await until('the small poster and the large one', async () => posters(start) >= 2, 5000); const again = door.log.length
  app = await person.reopen(); await app.see('Movies', { role: 'button' }); await red(); assert.equal(posters(again), 0)
  if (CLIENT === 'web') return
  await app.click('Back', 'button'); await app.click('Back', 'button'); await out(); await app.see('Password', { role: 'textbox' })
  await until('the posters to go', () => !existsSync(join(person.home, '.cache/peebee/posters')), 5000)
})
scenario('APP-1221 filling the screen', async () => {
  if (CLIENT === 'native') await app.manage()
  await home(); await play('Long Drift'); await moves(); const twice = async () => { await app.clickAt(640, 300); await app.clickAt(640, 300) }
  const { width, height } = await app.size(), full = await app.see('Full screen', { role: 'button' })
  assert.ok(full.x > width / 2 && full.y > height / 2)
  const goes = (on, how) => until(`${on ? 'a full screen' : 'a window'} after ${how}`, async () => {
    if ((await app.full()) !== on) return false
    const button = await app.find(on ? 'Leave full screen' : 'Full screen', 'button')
    // On Linux the window size and the button's name can change a frame before the button moves.
    // Wait for it to cross the right edge of the original window.
    return button && (CLIENT === 'web' || (button.x >= width) === on)
  }, 5000)
  await app.click('Full screen', 'button'); await goes(true, 'the button'); await app.click('Leave full screen', 'button'); await goes(false, 'the button')
  await app.key('f'); await goes(true, 'F'); await app.key('f'); await goes(false, 'F')
  if (CLIENT === 'native') {
    await app.key('F11'); await goes(true, 'F11')
    app.x11('keydown', 'Escape')
    try { await goes(false, 'Escape'); await sleep(1200) } finally { app.x11('keyup', 'Escape') } // sleep: hold Escape beyond the keyboard repeat delay
    await app.see('Pause', { role: 'button' })
  }
  await twice(); await goes(true, 'a double click'); await app.see('Pause', { role: 'button' }); await moves()
  await app.key('escape'); await goes(false, 'Escape'); await app.see('Pause', { role: 'button' })
  await app.key('f'); await goes(true, 'F'); await app.click('Back', 'button'); await app.see('Mark watched', { role: 'button' }); await until('a window again', async () => !(await app.full()), 5000)
})

// --- habits, in a browser -----------------------------------------------------------------------
if (CLIENT === 'web') {
  scenario('APP-50 the browser fills in the name and password', async () => {
    // As a browser does it: the focus stays in the name, whichever box is filled.
    await app.click('Name', 'textbox')
    for (const [name, text] of [['Name', USER], ['Password', PASS]]) {
      await app.page.getByRole('textbox', { name, exact: true }).evaluate((box, text) => { box.value = text; for (const e of ['input', 'change']) box.dispatchEvent(new Event(e, { bubbles: true })) }, text)
    }
    await until('the name', async () => (await app.find('Name', 'textbox')).value === USER); assert.equal((await app.find('Name', 'textbox')).focused, true)
    await app.key('enter'); await app.see('Movies', { role: 'button' })
  })
  scenario("APP-150 getting the app and saying when it can't be had", async () => {
    if (TARGET === 'peebee') {
      const get = how => api.get('/web/surface.wasm', { anonymous: true, headers: { 'Accept-Encoding': how } })
      const plain = await get('identity')
      assert.equal(plain.status, 200); assert.equal(plain.headers.get('content-encoding'), null)
      for (const [how, coding] of [['gzip, br', 'br'], ['br;q=0.5, gzip', 'gzip'], ['br;q=0, gzip;q=0', null]]) {
        const r = await get(how)
        assert.equal(r.headers.get('vary'), 'Accept-Encoding'); assert.equal(r.headers.get('content-encoding'), coding)
        assert.ok(r.buf.equals(plain.buf), 'the same app')
      }
    }
    const at = '**/surface.wasm'
    for (const [answer, why] of [[r => r.fulfill({ status: 502, contentType: 'text/html', body: '502' }), /could not start: .*HTTP/], [r => r.abort(), /could not start: ./]]) {
      await app.page.route(at, answer); await app.page.reload(); await app.page.getByRole('alert').filter({ hasText: why }).waitFor(); await app.page.unroute(at)
    }
    // The page tells its console too, which `check` would take for a mistake.
    app.errors.length = 0; await app.page.reload(); await signIn(); await app.see('Movies', { role: 'button' })
  })
  scenario('APP-1750 a browser that stores nothing', async () => {
    await app.page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('refused', 'SecurityError') } }))
    await app.page.reload(); await home(); await film('Red Tide'); await app.click('Back', 'button'); await app.see('Movies', { role: 'heading' })
    await app.page.reload(); await app.see('Sign in', { role: 'button' }); await app.see('Password', { role: 'textbox' })
  })
  scenario('APP-51 a pasted password leaves out line ends', async () => {
    await app.fill('Name', USER)
    await app.page.evaluate(t => navigator.clipboard.writeText(t), `${PASS}\r\n`)
    await app.click('Password', 'textbox'); await app.key('Control+v'); await app.key('enter'); await app.see('Movies', { role: 'button' })
  })
  scenario('APP-52 tabs share a sign-in', async () => {
    await home(); const other = await app.tab(); await other.see('Movies', { role: 'button' })
    await out(); await other.see('Sign in', { role: 'button' })
    await signIn(); await app.see('Movies', { role: 'button' }); await other.see('Movies', { role: 'button' })
    // It really is signed in, and has not ended the first tab's sign-in.
    await other.click('Movies', 'button'); await other.see('Red Tide', { role: 'button' })
    app = await person.reopen(); await app.see('Movies', { role: 'button' })
  })
  const back = () => app.page.goBack(), forward = () => app.page.goForward()
  scenario('APP-53 the browser goes back and forward through the screens', async () => {
    await home(); const start = await app.page.evaluate(() => history.length); await film('Red Tide')
    await app.key('F8'); await feedbackForm()
    await app.page.evaluate(() => history.go(-2)); await app.see('Home', { role: 'heading' })
    assert.equal(await app.page.evaluate(() => history.length), start + 2)
    await app.page.evaluate(() => history.go(2)); await app.see('Red Tide', { role: 'heading' })
    await back(); await app.see('Deep Trench', { role: 'button' }); await back(); await app.see('Shows', { role: 'button' })
    await forward(); await app.see('Deep Trench', { role: 'button' }); await forward(); await app.see('Red Tide', { role: 'heading' })
    // The app's own Back is the same step, not a new one.
    await app.click('Back', 'button'); await app.see('Movies', { role: 'heading' }); await app.key('escape'); await app.see('Home', { role: 'heading' })
    assert.equal(await app.page.evaluate(() => history.length), start + 2)
    await forward(); await app.see('Movies', { role: 'heading' }); await app.click('Long Drift', 'button'); await app.see('Long Drift', { role: 'heading' })
    await back(); await app.see('Movies', { role: 'heading' })
    await app.click('Sort: Name', 'button'); await app.see('Release date', { role: 'button' })
    await back(); await app.see('Home', { role: 'heading' })
    await settings()
    await app.click('Users', 'button'); await app.see('Users', { role: 'heading' }); await back(); await app.see('Settings', { role: 'heading' })
    for (const name of ['Audio language', 'Change password']) {
      await app.click(name, 'button'); await app.see(name, { role: 'heading' })
      await back(); await app.see('Settings', { role: 'heading' })
    }
    await forward(); await app.see('Users', { role: 'heading' })
    await back(); await app.see('Settings', { role: 'heading' }); await app.click('Audio language', 'button')
    await app.key('F8'); await feedbackForm(); await forward(); await app.see('Users', { role: 'heading' })
    await back(); await app.see('Settings', { role: 'heading' })
  })
  scenario('APP-53 the browser goes back out of the player', async () => {
    const { Id } = await movie('Long Drift'); await home(); await play('Long Drift')
    await skipToForty(); await app.key('f'); await until('full screen', () => app.full(), 5000)
    await app.key('?'); await app.see('Keyboard shortcuts')
    await back(); await app.gone('Position'); await until('out of full screen', async () => !await app.full(), 5000)
    await until('the resume button', async () => (await app.buttons()).some(b => /^Resume from/.test(b))); await until('the place on the server', async () => (await api.state(Id)).PlaybackPositionTicks >= 40e7, 3000)
    await forward(); await app.see('Pause', { role: 'button', ms: 20000 }); assert.ok(await app.position() >= 39)
  })
  scenario('APP-53 after signing out, Back and Forward show nothing of the library', async () => {
    await home(); await film('Red Tide'); await back(); await app.see('Movies', { role: 'heading' }); await back(); await out(); await app.see('Sign in', { role: 'button' })
    await forward(); await sleep(500); await app.see('Sign in', { role: 'button' }); assert.equal(await app.find('Red Tide'), undefined)
    await signIn(); await app.see('Movies', { role: 'button' })
  })
  scenario('APP-54 reloading stays where you were', async () => {
    await home(); await film('Red Tide'); await app.page.reload(); await app.see('Red Tide', { role: 'heading' }); await app.see('Play', { role: 'button' })
    await back(); await app.see('Movies', { role: 'heading' }); await app.see('Long Drift', { role: 'button' }); await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
    // A show's episodes come with it.
    await library('Shows'); await app.click('Fin Tales', 'button'); await app.see('Play Fin Tales S01E02', { role: 'button' }); await scrollToEnd('Fin Tales S01E02')
    await app.see('Fin Tales S01E02', { role: 'button' }); await app.page.reload(); await app.see('Fin Tales S01E02', { role: 'button' })
  })
  scenario('APP-54 reloading in the player keeps your place', async () => {
    await home(); await play('Long Drift')
    // The server got the first jump, but the page goes away before its answer comes.
    const n = door.log.length; door.holdReply = /Playing.Progress/
    await skipToForty(); const at = await app.position(); await app.page.reload()
    await until('the server to hear that the film was left', () => door.log.slice(n).some(l => l.endsWith('/Playing/Stopped')), 3000)
    // Only the last jump can follow the first. A Jellyfin might save the older one last.
    assert.ok(door.log.slice(n).filter(l => l.endsWith('/Playing/Progress')).length <= 2)
    door.open()
    const button = await until('the resume button', async () => (await app.buttons()).find(b => /^Resume from \d+:\d\d$/.test(b)))
    const [m, s] = button.match(/\d+/g).map(Number); near(m * 60 + s, at, 2, 'the button says')
    await app.see('Long Drift', { role: 'heading' })
    await back(); await app.see('Movies', { role: 'heading' }); await back(); await app.see('Home', { role: 'heading' })
  })
  scenario('APP-59 an address opens its page after signing in', async () => {
    const { Id } = await movie('Red Tide'); await app.page.goto('about:blank'); await app.page.goto(`${door.url}/web/index.html#/item/${Id}`)
    await signIn(); await app.see('Red Tide', { role: 'heading' }); await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
    // Whoever signs out is done with it.
    await out(); await app.see('Sign in', { role: 'button' }); await signIn(); await app.see('Home', { role: 'heading' })
  })
  scenario('APP-57 a tap brings the controls back', async () => {
    await home(); await play('Long Drift'); await shows('Long Drift'); await until('the controls to go', async () => !(await words()), 8000)
    await app.touch([{ x: 640, y: 300 }]); await until('the controls to return', words, 2000)
  })
  scenario('APP-1222 a tap on hidden controls only shows them', async () => {
    await home(); await play('Long Drift'); await shows('Long Drift'); const tap = async name => { const c = await app.find(name); await app.touch([{ x: c.x + c.w / 2, y: c.y + c.h / 2 }]) }
    for (const act of [() => tap('Pause'), () => tap('Back'), () => app.touch([{ x: 640, y: 300 }])]) {
      await until('the controls to go', async () => !(await words()), 8000); await act(); await until('the controls to return', words, 2000); await moves(); await app.see('Pause', { role: 'button' })
    }
    // Now they are there, so it counts.
    await tap('Pause'); await app.see('Play', { role: 'button' })
    if (app.cdp) {
      const touch = (type, ...touchPoints) => app.cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
      const middle = { x: 640, y: 300, id: 2 }, play = await app.find('Play', 'button')
      const first = { x: play.x + play.w / 2, y: play.y + play.h / 2, id: 1 }
      await app.touch([middle]); await until('hidden', async () => !(await words()), 2000)
      await touch('touchStart', first); await touch('touchStart', first, middle); await touch('touchEnd')
      await until('visible', words, 2000); assert.ok(await app.find('Play', 'button'))
      await app.touch([middle]); await until('hidden', async () => !(await words()), 2000)
      await touch('touchStart', middle); await app.resize(1160, 690); await touch('touchEnd')
      await until('visible after resize', words, 2000); assert.ok(await app.find('Play', 'button'))
      await app.touch([middle]); await until('hidden', async () => !(await words()), 2000)
      await touch('touchStart', middle); await touch('touchCancel')
      await app.key('k'); await app.see('Pause', { role: 'button' })
      await app.key('k'); await app.see('Play', { role: 'button' })
    }
    await tap('Speed'); await app.see('1.25×', { role: 'button' }); await tap('1.25×')
    await app.clickAt(640, 300); await app.see('Pause', { role: 'button' })
  })
  scenario('APP-55 a page can be opened by its address', async () => {
    await home(); const start = app.page.url(); await film('Red Tide'); const at = app.page.url(); assert.notEqual(at, start)
    app = await person.reopen(); await app.see('Home', { role: 'heading' })
    const other = await app.tab(); await other.page.goto('about:blank'); await other.page.goto(at); await other.see('Red Tide', { role: 'heading' })
    await other.click('Back', 'button'); await other.see('Home', { role: 'heading' })
    // An address is only words that anyone can write.
    for (const bad of ['#/item/../../Users', '#/item/', '#/nothing/here', '#/item/%']) { await other.page.goto('about:blank'); await other.page.goto(start + bad); await other.see('Home', { role: 'heading' }) }
  })
}

// --- a library of many films, on a server of its own --------------------------------------------
const LONG = 'The Extraordinarily Long And Winding Name That Nobody Could Ever Fit On One Line Of Any Window At All'
const manyFilms = (fn, count = 45) => async () => {
  const own = await readyServer(), dir = mkdtempSync(join(tmpdir(), 'big-')), one = join(MEDIA, 'movies/Red Tide (2019)')
  try {
    for (let i = 1; i <= count; i++) { mkdirSync(join(dir, `Film ${i}`)); copyFileSync(join(MEDIA, 'movies/A Green Sea (2005)/A Green Sea (2005).mp4'), join(dir, `Film ${i}/x.mp4`)) }
    for (const [name, at] of [['Documentaries', dir], ['Films For Children', one], ['Concerts And Music', one], [LONG, one]]) assert.equal((await addLibrary(own.admin, name, 'movies', at)).status, 204)
    await scan(own.admin, 'the films', async () => (await own.admin.movies()).Items.filter(i => /^Film \d/.test(i.Name) && i.RunTimeTicks > 0).length === count)
    await person.leave(); person = new Person(own.server.url); app = await person.open()
    await signIn(); await app.see('Documentaries', { role: 'button' }); await fn(count)
  } finally { await own.server.close(); rmSync(dir, { recursive: true, force: true }) }
}
const focused = async () => (await app.controls()).find(c => c.focused && c.role !== 'application')
scenario('APP-33 the Tab key reaches all of a long list, and Back returns to where you were', manyFilms(async () => {
  await library('Documentaries'); await app.see('Film 1', { role: 'button' }); await tabTo('Film 1')
  for (let i = 2; i <= 45; i++) {
    await app.key('tab'); const c = await until(`the focus on Film ${i}`, async () => { const c = await focused(); return c?.name === `Film ${i}` && c }, 3000), { height } = await app.size()
    assert.ok(c.y + c.h / 2 > 0 && c.y + c.h / 2 < height, `Film ${i} is at ${c.y}, in a window ${height} high`)
  }
  const before = await focused()
  await app.key('enter')
  await until('the last thumbnail with its play button below it', async () => {
    const row = await app.controls(), film = row.find(c => c.name === 'Film 45' && c.role === 'button'), play = row.find(c => c.name === 'Play')
    return film && play && film.y < before.y && film.h >= before.h - 1 && film.y + film.h < play.y && play.h >= 44
  }, 5000)
  await app.key('escape')
  await until('the focus back on Film 45', async () => (await focused())?.name === 'Film 45', 5000)
  // Back up again, past what was let go of on the way down.
  for (let i = 44; i >= 1; i--) { await app.key('shift+tab'); await until(`the focus on Film ${i}`, async () => (await focused())?.name === `Film ${i}`, 3000) }
  await app.key('enter'); await app.see('Film 1', { role: 'heading' })
  await app.key('right'); await until('the next thumbnail', async () => (await focused())?.name === 'Film 2', 3000)
  await app.key('enter'); await app.see('Film 2', { role: 'heading' })
  await app.key('escape')
  await until('Back to the second thumbnail', async () => (await focused())?.name === 'Film 2', 3000)
}), 180000)
if (CLIENT === 'web') {
scenario('APP-56 a finger scrolls a list', manyFilms(async () => {
  await library('Documentaries'); await app.see('Film 1', { role: 'button' })
  const films = async () => (await app.controls()).filter(c => c.role === 'button' && /^Film \d+$/.test(c.name)).map(c => ({ n: +c.name.slice(5) - 1, y: c.y }))
  // Measure from the resting grid, after the library's 10 px entrance animation.
  const sort = await app.see('Sort: Name', { role: 'button' })
  await until('the grid below Sort', async () => (await films())[0]?.y <= sort.y + sort.h + 16.5, 5000)
  const first = await films(), top = first[0].y, across = first.filter(c => c.y === top).length, line = first[across].y - top
  // How far the list is scrolled, going by the lowest film, because one that is partly out at the top says where it is cut off.
  const at = async () => { const c = (await films()).filter(c => c.y > top + 1).at(-1); return Math.floor(c.n / across) * line - (c.y - top) }
  const still = async () => { let was; await until('the list to be still', async () => { const now = await at(), same = now === was; was = now; return same }); return was }
  // Held still before it lets go, so the list ends where the finger does.
  await app.touch([{ x: 300, y: 600 }, { x: 300, y: 300 }], 200); near(await still(), 300, 2, 'after 300 up')
  await app.touch([{ x: 300, y: 300 }, { x: 300, y: 500 }], 200); near(await still(), 100, 2, 'and 200 down')
  // The list is still moving while the tap travels to the browser. Take the last card's
  // position when the finger actually touches down. It must stay there.
  const stop = async () => {
    await app.page.evaluate(() => {
      window.touched = null
      window.beforeTouch = () => {
        window.beforeTouch = null
        const card = [...document.querySelectorAll('button[aria-label^="Film "]')].at(-1)
        window.touched = [card.getAttribute('aria-label'), card.getBoundingClientRect().y]
      }
    })
    await app.touch([{ x: 300, y: 400 }]); const stopped = await still()
    await app.see('Documentaries', { role: 'heading' })
    const [name, y] = await app.page.evaluate(() => window.touched)
    near((await app.see(name, { role: 'button' })).y, y, 2, name)
    return stopped
  }
  // A flick glides on. The touch that stops it opens nothing, and nor did any swipe.
  await app.touch([{ x: 300, y: 600 }, { x: 300, y: 350 }])
  await sleep(100) // sleep: how far a flick carries the list in the first tenth of a second
  const gliding = await at()
  assert.ok(gliding > 360, `a flick of 250 went ${gliding - 100}`)
  const stopped = await stop()
  // A finger that rests before moving can still flick, even if the browser reports just one move.
  await app.touch([{ x: 300, y: 600 }, { x: 300, y: 532 }], 0, { steps: 1, before: 140 })
  await until('the list to glide beyond the short flick', async () => await at() > stopped + 78, 5000)
  await stop()
  for (let i = 0; i < 6; i++) await app.touch([{ x: 300, y: 650 }, { x: 300, y: 150 }])
  await app.see('Film 45', { role: 'button' }); await still(); const c = await app.find('Film 45', 'button'); await app.touch([{ x: c.x + 40, y: c.y + 40 }]); await app.see('Film 45', { role: 'heading' })
}), 180000)
}
scenario('APP-34 names on controls keep their shape', manyFilms(async () => {
  await app.resize(480, 640); const { width } = await app.size()
  for (const n of ['Documentaries', 'Films For Children', 'Concerts And Music']) { const c = await app.see(n, { role: 'button' }); assert.ok(c.w > 6 * n.length && c.x + c.w <= width, `"${n}" is ${c.w} wide, at ${c.x}`) }
  const c = await app.see(LONG, { role: 'button' }); assert.ok(c.x >= 0 && c.x + c.w <= width, `the long name is ${c.w} wide, at ${c.x}`)
  const short = await app.see('Documentaries', { role: 'button' })
  assert.ok(c.h > short.h + 12, `no room to wrap the name in ${c.h} points`)
  await app.click(LONG, 'button')
  const title = await app.see(LONG, { role: 'heading' }), back = await app.see('Back', { role: 'button' })
  assert.ok(title.y >= back.y + back.h, 'a long title should have its own row')
}), 180000)
scenario('APP-36 drag the scrollbar from the last film back to the first', manyFilms(async count => {
  await library('Documentaries'); await app.see('Film 1', { role: 'button' })
  const { width, height } = await app.size(), x = width - 10
  const visible = async name => { const c = await app.find(name, 'button'); return c && c.y >= 0 && c.y + c.h <= height + 1 }
  await app.key('end'); await until('the last film', () => visible('Film ' + count), 5000)
  const start = { x, y: height - 36 }, finish = { x, y: 10 }
  if (CLIENT === 'web') {
    await app.touch([start, finish], 200)
    await until('the first film after a touch drag', () => visible('Film 1'), 5000)
    await app.key('end'); await until('the last film again', () => visible('Film ' + count), 5000)
  }
  await app.hold(start, finish)
  try { await until('the first film while dragging', () => visible('Film 1'), 5000) } finally { await app.release() }
}))
scenario('APP-36 the arrow keys move through a list, and End and Home scroll it', manyFilms(async count => {
  // The one with the focus can be out of the window until the list has moved.
  const on = async (key, name) => {
    await app.key(key); const { height } = await app.size()
    await until(`the focus on ${name}, in the window, after ${key}`, async () => { const c = await focused(); return c?.name === name && c.y + c.h / 2 > 0 && c.y + c.h / 2 < height }, 5000)
  }
  await library('Documentaries'); await app.see('Film 1', { role: 'button' }); await tabTo('Film 1')
  const at = (await app.controls()).filter(c => /^Film \d/.test(c.name) && c.role === 'button'), across = at.filter(c => Math.abs(c.y - at[0].y) < 5).length
  assert.ok(across > 1 && across < 23, `${across} beside each other`)
  await on('right', 'Film 2'); await on('down', `Film ${2 + across}`); await on('down', `Film ${2 + 2 * across}`); await on('up', `Film ${2 + across}`); await on('left', `Film ${1 + across}`)
  // End and Home only scroll. What comes next goes on from the film that has the focus.
  const last = async () => { const c = await app.find(`Film ${count}`, 'button'), { height } = await app.size(); return !!c && c.y >= 0 && c.y + c.h <= height + 1 }
  const end = async () => { await app.key('end'); await until('the last film', last, 5000) }
  await end(); await on('down', `Film ${1 + 2 * across}`); await on('up', `Film ${1 + across}`)
  await end(); await on('tab', `Film ${2 + across}`); await on('shift+tab', `Film ${1 + across}`)
  await end(); await on('home', `Film ${1 + across}`); assert.equal(await last(), false)
  await end(); await app.key('enter'); await app.see('Play', { role: 'button' }); await app.see(`Film ${1 + across}`, { role: 'heading' })
  await app.see(`Film ${1 + across}`, { role: 'button' }); await app.key('escape')
  await app.key('escape'); await app.fill('Search', 'ilm 4'); await app.see('Film 45', { role: 'button' })
  // In a text box they still move the caret.
  await app.key('home'); await app.type('F'); await app.key('end'); await app.type('5')
  await until('"Film 45" in the search box', async () => (await app.find('Search', 'textbox'))?.value === 'Film 45', 5000)
}, 251), 180000) // More than the first 240. End must bring in the rest.
scenario('APP-35 a screen reader hears what went wrong', async () => {
  await signIn(USER, 'wrong'); await app.see('Wrong name or password', { role: 'alert' })
  await home(); await app.fill('Search', 'zzzz'); await app.see('Nothing found', { role: 'status' })
  if (CLIENT === 'web') {
    // A second copy in a live region would still tell a screen reader there was no result.
    const notice = app.page.getByText('Nothing found', { exact: true })
    assert.equal(await notice.count(), 1)
    await app.fill('Search', 'tren'); await app.see('Deep Trench', { role: 'button' })
    assert.equal(await notice.count(), 0)
  }
})
