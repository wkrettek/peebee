// Drives the web and native clients the way a person would: real pointer, real keys, and what is on
// screen. Both drivers offer the same few verbs, so client.test.mjs has one set of steps.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sleep, until } from './lib.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
export const CLIENT = process.env.CLIENT ?? 'web'
if (!['web', 'native'].includes(CLIENT)) throw Error(`CLIENT must be web or native, not ${CLIENT}`)
/// Which browser the web client runs in.
export const BROWSER = process.env.BROWSER || 'chromium'
if (!['chromium', 'firefox'].includes(BROWSER)) throw Error(`BROWSER must be chromium or firefox, not ${BROWSER}`)
export const SIZE = { width: 1280, height: 720 }

/// What both clients can do. `controls()` gives [{ role, name, value, disabled, focused, x, y, w, h }].
class Client {
  async find(name, role) {
    const all = await this.controls()
    return all.find(c => c.name === name && (!role || c.role === role) && c.w > 0 && c.h > 0)
  }
  see(name, { role, ms = 10000 } = {}) { return until(`"${name}"${role ? ` (${role})` : ''} to appear`, () => this.find(name, role), ms) }
  gone(name, ms = 10000) { return until(`"${name}" to go`, async () => !(await this.find(name)), ms) }
  async click(name, role) { const c = await this.see(name, { role }); if (['Play','Resume from 3:23','Back','vfr mkv','line mp4'].includes(name)) console.log('CLICK',name,c.x,c.y,c.w,c.h,Number(process.hrtime.bigint())/1e6); await this.clickAt(c.x + c.w / 2, c.y + c.h / 2) }
  async fill(name, text) { await this.click(name, 'textbox'); await this.key('ctrl+a'); await this.type(text) }
  /// Names of buttons, in the order they are on screen.
  async buttons() { return (await this.controls()).filter(c => c.role === 'button').map(c => c.name) }
  async text() { return (await this.controls()).map(c => c.name) }
  /// The player's position in seconds, from its "Position" control ("1:40").
  async position() {
    const c = await this.find('Position'); if (!c) throw Error('no "Position" on screen')
    return c.value.split(':').reduce((a, x) => a * 60 + +x, 0)
  }
  /// The average colour of a box in the middle of the window, away from any controls.
  async picture() {
    const f = join(this.dir, 'shot.png'); await this.screenshot(f)
    const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'crop=iw/8:ih/8,scale=1:1:flags=area,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'])
    return { r, g, b }
  }
}

class Web extends Client {
  static async open(url, home) {
    const c = new Web(); c.dir = home
    const require = createRequire(import.meta.url)
    const browser = require(process.env.PLAYWRIGHT ?? 'playwright')[BROWSER]
    const how = BROWSER === 'firefox'
      // Tests may write to the clipboard, as another program would.
      ? { firefoxUserPrefs: { 'dom.events.testing.asyncClipboard': true } }
      : { channel: process.env.CHROME_CHANNEL ?? 'chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'], permissions: ['clipboard-read', 'clipboard-write'] }
    c.ctx = await browser.launchPersistentContext(join(home, 'profile'), { headless: true, viewport: SIZE, ...how })
    c.page = c.ctx.pages()[0] ?? await c.ctx.newPage()
    c.errors = []; c.page.on('pageerror', e => c.errors.push(e.message))
    await c.ctx.addInitScript(() => {
      // APP-56 needs the position at touch-down, before the app handles the press.
      addEventListener('pointerdown', e => { if (e.pointerType === 'touch') window.beforeTouch?.() }, true)
      const s = navigator.mediaSession, keep = window.wanted = {}, set = s.setActionHandler.bind(s), at = s.setPositionState.bind(s)
      s.setActionHandler = (name, fn) => { set(name, fn); keep[name] = fn }; s.setPositionState = w => { at(w); keep.where = w }
    })
    await c.page.goto(`${url}/web/index.html`)
    return c
  }
  /// Another tab of the same browser. It goes when the browser does.
  async tab() {
    const t = Object.assign(new Web(), { dir: this.dir, ctx: this.ctx, errors: this.errors, page: await this.ctx.newPage() })
    t.page.on('pageerror', e => t.errors.push(e.message))
    await t.page.goto(this.page.url())
    return t
  }
  async controls() {
    return this.page.evaluate(() => {
      const roles = { BUTTON: 'button', INPUT: 'textbox', H1: 'heading', H2: 'heading', IMG: 'img' }, out = []
      for (const e of document.querySelectorAll('button, input, h1, h2, img, [role]')) {
        if (e.closest('[aria-hidden="true"], [inert]')) continue
        const r = e.getBoundingClientRect(), role = e.getAttribute('role') ?? roles[e.tagName]
        out.push({ role, name: (e.getAttribute('aria-label') ?? e.alt ?? e.textContent ?? '').trim(), value: e.type === 'password' ? '' : e.getAttribute('aria-valuetext') ?? (e.value || e.getAttribute('aria-description') || ''),
          secret: e.type === 'password', disabled: !!e.disabled || e.getAttribute('aria-disabled') === 'true', focused: document.activeElement === e, checked: e.getAttribute('aria-checked') === 'true', x: r.x, y: r.y, w: r.width, h: r.height })
      }
      return out
    })
  }
  clickAt(x, y) { return this.page.mouse.click(x, y) }
  /// Holds the pointer down at the first point and moves to the last. `release` lets go there.
  async hold(...points) { await this.page.mouse.move(points[0].x, points[0].y); await this.page.mouse.down(); await this.pull(...points.slice(1)) }
  async pull(...points) { for (const p of points) await this.page.mouse.move(p.x, p.y, { steps: 5 }) }
  release() { return this.page.mouse.up() }
  type(text) { return this.page.keyboard.type(text) }
  key(k) { return this.page.keyboard.press({ 'ctrl+a': 'ControlOrMeta+a', 'shift+tab': 'Shift+Tab', space: 'Space', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', home: 'Home', end: 'End', escape: 'Escape', enter: 'Enter', tab: 'Tab' }[k] ?? k) }
  screenshot(path) { return this.page.screenshot({ path }) }
  /// A finger that goes down at the first of `points`, along the others, and up. Two points are a tap if
  /// they are the same. It rests for `rest` ms before it lets go, and without a rest it is a flick.
  async touch(points, rest = 0, { steps = 8, before = 0 } = {}) {
    // A busy browser can take longer to answer than a flick lasts. Give the events the finger's times.
    if (BROWSER === 'chromium') this.cdp ??= await this.ctx.newCDPSession(this.page)
    let time = Date.now()
    const wait = ms => { time += ms; return sleep(ms) }
    const at = (type, point) => this.cdp
      ? this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [], timestamp: time / 1000 })
      : this.page.evaluate(([type, p, time]) => {
        // Playwright can't move a finger in Firefox, so the page gets the same events from here.
        const f = window.finger ??= {}; if (p) Object.assign(f, p); const on = type === 'touchStart' ? f.on = document.elementFromPoint(f.x, f.y) : f.on
        const event = new PointerEvent({ touchStart: 'pointerdown', touchMove: 'pointermove', touchEnd: 'pointerup' }[type], { bubbles: true, cancelable: true, composed: true, pointerId: 77, pointerType: 'touch', isPrimary: true, clientX: f.x, clientY: f.y, button: type === 'touchMove' ? -1 : 0, buttons: type === 'touchEnd' ? 0 : 1 })
        Object.defineProperty(event, 'timeStamp', { value: time - performance.timeOrigin })
        on.dispatchEvent(event)
      }, [type, point, time])
    await at('touchStart', points[0])
    if (before) await wait(before)
    for (let i = 1; i < points.length; i++) for (let n = 1; n <= steps; n++) {
      const [a, b] = [points[i - 1], points[i]]; await at('touchMove', { x: a.x + (b.x - a.x) * n / steps, y: a.y + (b.y - a.y) * n / steps }); await wait(12)
    }
    if (rest) { await wait(rest); await at('touchMove', points.at(-1)) }
    await at('touchEnd')
  }
  /// What the browser shows of the film, or undefined, and its media keys. Nothing can press those for real
  /// here, so the page keeps what it gave the browser for them.
  async outside() {
    return this.page.evaluate(() => { const m = navigator.mediaSession.metadata, w = window.wanted?.where; return m ? { title: m.title, going: navigator.mediaSession.playbackState === 'playing', length: w.duration, at: w.position, poster: m.artwork[0]?.src ?? '' } : undefined })
  }
  async press(what, by) { return this.page.evaluate(([what, by]) => { const h = window.wanted; what === 'toggle' ? h[navigator.mediaSession.playbackState === 'playing' ? 'pause' : 'play']() : what === 'stop' ? h.stop() : what === 'seek' ? h.seekto({ seekTime: by }) : by < 0 ? h.seekbackward({ seekOffset: -by }) : h.seekforward({ seekOffset: by }) }, [what, by]) }
  /// Whether the client fills the screen.
  async full() { return this.page.evaluate(() => !!document.fullscreenElement) }
  async resize(width, height) { await this.page.setViewportSize({ width, height }); await sleep(500) }
  async size() { return this.page.viewportSize() }
  /// The icons that the page names, as the server sends them.
  async icons() {
    const links = await this.page.$$eval('link[rel~="icon"], link[rel="apple-touch-icon"]', ls => ls.map(l => [l.rel, l.href]))
    const icons = await Promise.all(links.map(async ([, href]) => { const r = await fetch(href); if (!r.ok) throw Error(`${href}: ${r.status}`); return { type: r.headers.get('content-type'), bytes: Buffer.from(await r.arrayBuffer()) } }))
    return { kind: links.map(([rel]) => rel), icons }
  }
  async check() { if (this.errors.length) throw Error(`the page reported: ${this.errors.join('; ')}`) }
  async close() {
    // Let the tab finish closing before shutting down its persistent profile.
    try { await this.page.close() } finally { await this.ctx.close() }
  }
}

/// The app writes what is on the screen between two pictures of the film. A busy disk took up to 33 ms for that.
const MEMORY = existsSync('/dev/shm') ? '/dev/shm' : tmpdir()
let display = Number(process.env.E2E_DISPLAY ?? 80)
class Native extends Client {
  static async open(url, home, own = false) {
    const bin = process.env.PEEBEE_CLIENT ?? process.env.PEEBEE_NATIVE ?? join(root, 'build/peebee-client')
    if (!existsSync(bin)) throw Error(`no native client at ${bin}: build it first, or set PEEBEE_CLIENT`)
    const c = new Native(); c.dir = home; c.url = url; c.display = `:${display++}`; c.tree = join(MEMORY, `${basename(home)}.json`); rmSync(c.tree, { force: true })
    c.x = spawn('Xvfb', [c.display, '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
    c.env = { ...process.env, DISPLAY: c.display, WAYLAND_DISPLAY: '', HOME: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_DATA_HOME: join(home, 'data') }
    if (process.env.RUNNER_TEMP) c.env.MESA_SHADER_CACHE_DIR ??= process.env.RUNNER_TEMP
    // The bus of a desktop, for the media keys.
    const bus = `unix:path=${join(home, 'bus')}`; rmSync(join(home, 'bus'), { force: true }); c.env.DBUS_SESSION_BUS_ADDRESS = bus
    c.bus = spawn('dbus-daemon', ['--session', '--nofork', '--nopidfile', `--address=${bus}`], { stdio: 'ignore' }); await until('the bus', () => existsSync(join(home, 'bus')), 10000, 25)
    await until('the display', () => { execFileSync('xdotool', ['getdisplaygeometry'], { env: c.env, stdio: 'ignore' }); return true }, 10000, 25)
    c.log = ''
    // Unless a test is about the window's own size.
    c.proc = spawn(bin, [...(own ? [] : ['--size', `${SIZE.width}x${SIZE.height}`]), '--a11y-file', c.tree], { env: c.env, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const p of [c.proc.stdout, c.proc.stderr]) p.on('data', d => { c.log = (c.log + d).slice(-10000) })
    await until('the window', async () => { await c.check(); return (await c.controls()).length > 0 }, 20000, 25)
    c.win = execFileSync('xdotool', ['search', '--onlyvisible', '--pid', `${c.proc.pid}`], { env: c.env }).toString().trim().split('\n').at(-1)
    c.x11('windowmove', c.win, '0', '0', 'windowfocus', c.win)
    // The tests give a new window their server. An empty URL leaves the first screen as it is.
    if (url && await c.find('Add server', 'button')) {
      await c.click('Add server', 'button')
      await c.see('Server', { role: 'textbox' })
    }
    if (url && await c.find('Server', 'textbox')) await c.fill('Server', url)
    return c
  }
  x11(...args) { execFileSync('xdotool', args.map(String), { env: this.env, stdio: 'ignore' }) }
  async controls() { return existsSync(this.tree) ? JSON.parse(readFileSync(this.tree, 'utf8')) : [] }
  /// What a desktop shows of the film, or undefined, and its keys.
  async outside() {
    const ask = (...a) => execFileSync('playerctl', ['-p', 'peebee', ...a], { env: this.env, stdio: 'pipe' }).toString().trim()
    try { return { title: ask('metadata', 'xesam:title'), going: ask('status') === 'Playing', length: Number(ask('metadata', 'mpris:length')) / 1e6, at: Number(ask('position')), poster: ask('metadata', 'mpris:artUrl') } } catch (e) { if (/No players found/.test(e.stderr)) return; throw e }
  }
  async press(what, by) { execFileSync('playerctl', ['-p', 'peebee', ...{ toggle: ['play-pause'], stop: ['stop'], skip: ['position', `${Math.abs(by)}${by < 0 ? '-' : '+'}`], seek: ['position', `${by}`] }[what]], { env: this.env, stdio: 'pipe' }) }
  /// Without a window manager, as here until now, no window can fill the screen.
  async manage() {
    this.wm = spawn('openbox', ['--sm-disable'], { env: this.env, stdio: 'ignore' })
    await until('the window manager', () => { this.x11('windowactivate', this.win); return execFileSync('xdotool', ['getactivewindow'], { env: this.env, stdio: 'pipe' }).toString().trim() === this.win }, 10000)
  }
  async full() { const { width, height } = await this.size(); return width === 1920 && height === 1080 }
  async clickAt(x, y) { this.x11('mousemove', '--window', this.win, Math.round(x), Math.round(y), 'click', 1) }
  async hold(...points) { this.x11('mousemove', Math.round(points[0].x), Math.round(points[0].y)); this.x11('mousedown', 1); await this.pull(...points.slice(1)) }
  async pull(...points) { for (const p of points) { this.x11('mousemove', Math.round(p.x), Math.round(p.y)); await sleep(50) } }
  async release() { this.x11('mouseup', 1) }
  async type(text) { this.x11('type', '--delay', '5', text) }
  async key(k) { this.x11('key', { space: 'space', left: 'Left', right: 'Right', up: 'Up', down: 'Down', home: 'Home', end: 'End', escape: 'Escape', enter: 'Return', tab: 'Tab', 'shift+tab': 'shift+Tab', '>': 'greater', '<': 'less', ']': 'bracketright', '[': 'bracketleft' }[k] ?? k) }
  async screenshot(path) {
    const { width, height } = await this.size()
    // Playwright makes the folder for the first failure picture. FFmpeg needs it to exist.
    mkdirSync(dirname(path), { recursive: true })
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'x11grab', '-video_size', `${width}x${height}`, '-i', `${this.display}.0+0,0`, '-frames:v', '1', path], { env: this.env })
  }
  async resize(width, height) { this.x11('windowsize', '--sync', this.win, width, height); await sleep(500) }
  async size() {
    const g = Object.fromEntries(execFileSync('xdotool', ['getwindowgeometry', '--shell', this.win], { env: this.env }).toString().trim().split('\n').map(l => l.split('=')))
    return { width: +g.WIDTH, height: +g.HEIGHT }
  }
  /// The icon that a desktop would find for the menu, and for this window by its class.
  async icons() {
    const share = join(root, 'build/share'), entry = Object.fromEntries(readFileSync(join(share, 'applications/peebee.desktop'), 'utf8').split('\n').filter(l => l.includes('=')).map(l => l.split('=')))
    const icon = { type: 'image/svg+xml', bytes: readFileSync(join(share, `icons/hicolor/scalable/apps/${entry.Icon}.svg`)) }
    const windows = execFileSync('xdotool', ['search', '--onlyvisible', '--class', `^${entry.StartupWMClass}$`], { env: this.env }).toString().trim().split('\n')
    return { kind: ['menu', ...windows.includes(this.win) ? ['window'] : []], icons: [icon] }
  }
  async check() { if (this.proc.exitCode !== null || this.proc.signalCode) throw Error(`the client closed (${this.proc.exitCode ?? this.proc.signalCode}):\n${this.log}`) }
  async close() {
    const done = new Promise(r => this.proc.exitCode === null && !this.proc.signalCode ? this.proc.on('exit', r) : r()); this.proc.kill('SIGTERM'); await done; this.wm?.kill(); this.bus.kill(); this.x.kill()
    // Killed by the signal, it couldn't have told the server anything.
    if (this.proc.signalCode === 'SIGTERM') throw Error('the client was killed instead of closing')
  }
}

/// A person at a computer: their saved settings live as long as this does, across restarts.
export class Person {
  constructor(url) { this.url = url; this.home = mkdtempSync(join(tmpdir(), `${CLIENT}-`)) }
  /// `own` leaves the size of the window to the client.
  async open(own) { this.app = await (CLIENT === 'web' ? Web : Native).open(this.url, this.home, own); return this.app }
  async reopen(own) { await this.app.close(); return this.open(own) }
  async leave() { await this.app?.close().catch(() => {}); rmSync(this.home, { recursive: true, force: true }); if (this.app?.tree) rmSync(this.app.tree, { force: true }) }
}
