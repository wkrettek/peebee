// What is really heard: a sound server of its own, without a sound card, and a recording of it. The player says which
// moment of the film is when. What it says of its sound counts for nothing.
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
export const RATE = 48000, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Number(process.hrtime.bigint())
// Each second begins with a chirp of 60 ms, and then says its number: 16 tones of 25 ms. A quiet steady tone lies below.
const chirp = t => Math.sin(Math.PI * t / .06) ** 2 * Math.sin(2 * Math.PI * (600 * t + 3400 / .12 * t * t))
export function film(file, seconds, tone) {
  const b = new Float32Array(seconds * RATE * 2)
  for (let i = 0, ph = 0; i < seconds * RATE; i++) {
    const s = Math.floor(i / RATE), t = i / RATE - s; let v = .04 * Math.sin(2 * Math.PI * 220 * i / RATE)
    if (t < .06) v += .5 * (tone ? Math.sin(Math.PI * t / .06) ** 2 * Math.sin(2 * Math.PI * 3000 * t) : chirp(t)); else if (t >= .1 && t < .5) { ph += 2 * Math.PI * ((s >> (15 - Math.floor((t - .1) / .025))) & 1 ? 2400 : 1200) / RATE; v += .2 * Math.sin(ph) }
    b[2 * i] = b[2 * i + 1] = v
  }
  writeFileSync(file, Buffer.from(b.buffer))
}
/// A film of one steady tone.
export function hum(file, seconds, hz = 220, loud = .5) {
  const b = new Float32Array(seconds * RATE * 2); for (let i = 0; i < b.length / 2; i++) b[2 * i] = b[2 * i + 1] = loud * Math.sin(2 * Math.PI * hz * i / RATE)
  writeFileSync(file, Buffer.from(b.buffer))
}
export class Room {
  /// `kind` is `pulse` or `pipewire`. Before `open` there is no sound server.
  constructor(kind = 'pulse') {
    this.dir = mkdtempSync(join(tmpdir(), 'ear-')); this.kind = kind; mkdirSync(join(this.dir, 'pulse'), { mode: 0o700 }); this.all = []
    this.env = { ...process.env, HOME: this.dir, XDG_RUNTIME_DIR: this.dir, PULSE_SERVER: `unix:${this.dir}/pulse/native`, DBUS_SESSION_BUS_ADDRESS: `unix:path=${this.dir}/bus` }; delete this.env.PULSE_RUNTIME_PATH
  }
  run(name, ...args) { const { PULSE_SERVER, ...env } = this.env, p = spawn(name, args, { env, stdio: ['ignore', 'ignore', process.env.LOUD ? 'inherit' : 'ignore'] }); this.all.push(p); return p }
  tell(...args) { return execFileSync('pactl', args, { env: this.env, stdio: ['ignore', 'pipe', 'ignore'] }).toString() }
  async there(file) { for (let i = 0; !existsSync(join(this.dir, file)); i++) { if (i > 400) throw Error(`no ${file}: is ${this.kind} installed?`); await sleep(20) } }
  async open() {
    if (this.kind === 'pulse') {
      this.server = this.run('pulseaudio', '-n', '--daemonize=no', '--exit-idle-time=-1', '--use-pid-file=no', '--log-target=stderr', '-L', `module-native-protocol-unix auth-anonymous=1 socket=${this.dir}/pulse/native`); await this.there('pulse/native')
    } else {
      // Without Bluetooth, which wants somebody to be logged in.
      const wp = join(this.dir, 'wp'), conf = join(wp, 'wireplumber.conf'); cpSync('/usr/share/wireplumber', wp, { recursive: true }); writeFileSync(conf, readFileSync(conf, 'utf8').split('\n').filter(l => !l.includes('bluetooth.lua')).join('\n')); this.env.WIREPLUMBER_CONFIG_DIR = wp
      this.run('dbus-daemon', '--session', '--nofork', `--address=unix:path=${this.dir}/bus`); await this.there('bus'); this.run('pipewire'); await this.there('pipewire-0'); this.run('wireplumber'); this.server = this.run('pipewire-pulse'); await this.there('pulse/native')
    }
    for (let i = 0; ; i++) { try { this.speakers('a'); return this } catch (e) { if (i > 50) throw e; await sleep(50) } }
  }
  /// Speakers that nobody hears, and taking them away.
  speakers(name) { this[name] = this.tell('load-module', 'module-null-sink', `sink_name=${name}`, 'rate=48000').trim() }
  unplug(name) { this.tell('unload-module', this[name]) }
  /// To record other speakers at the same time.
  beside() { return Object.assign(Object.create(Room.prototype), { dir: this.dir, env: this.env, all: this.all }) }
  /// The same for a player that knows ALSA only.
  card() {
    const conf = join(this.dir, 'asound.conf'); writeFileSync(conf, `pcm.!default { type pulse server "unix:${this.dir}/pulse/native" }\n`)
    return { env: { ...this.env, ALSA_CONFIG_PATH: conf, PULSE_SERVER: `unix:${this.dir}/none` } }
  }
  /// Records from now on. A piece can only come late, never early, so the earliest one says when the first frame was.
  /// Whoever listens closely makes the sound server work in small blocks of `ms`. With 100 it does as it likes.
  async listen(sink = 'a', ms = 10) {
    this.parts = []; this.bytes = 0; this.zero = Infinity
    this.rec = spawn('parec', [`--latency-msec=${ms}`, '--format=float32le', '--rate=48000', '--channels=1', '-d', sink + '.monitor'], { env: this.env })
    const rec = this.rec
    this.all.push(rec)
    const recording = { rec, error: null }
    this.recording = recording
    rec.on('error', error => { recording.error = error })
    rec.on('close', (code, signal) => { recording.error ??= Error(`parec exited with ${signal ?? code}`) })
    rec.stdout.on('data', d => {
      if (this.recording !== recording) return
      const t = now()
      this.parts.push(d)
      this.bytes += d.length
      this.zero = Math.min(this.zero, t - this.bytes / 4 / RATE * 1e9)
    })
    await this.recorded(() => this.bytes > 0, 5000)
  }
  recorded(enough, ms) {
    const recording = this.recording
    if (!recording) throw Error('start recording before waiting for samples')
    if (enough()) return
    if (recording.error) throw recording.error
    const { rec } = recording
    return new Promise((resolve, reject) => {
      const clean = () => {
        clearTimeout(timer)
        rec.stdout.off('data', data)
        rec.off('error', closed)
        rec.off('close', closed)
      }
      const data = () => { if (this.recording === recording && enough()) { clean(); resolve() } }
      const closed = () => { clean(); reject(recording.error) }
      const timer = setTimeout(() => { clean(); reject(Error(`parec did not deliver enough samples within ${ms} ms`)) }, ms)
      rec.stdout.on('data', data)
      rec.once('error', closed)
      rec.once('close', closed)
    })
  }
  heard() { const b = Buffer.concat(this.parts); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3))) }
  /// Every chirp: when it was heard, and the number of its second.
  marks() {
    const x = this.heard(), n = .06 * RATE, w = Float32Array.from({ length: n }, (_, i) => chirp(i / RATE)), found = []
    const at = i => { let c = 0, p = 1e-9; for (let k = 0; k < n; k += 2) { c += x[i + k] * w[k]; p += x[i + k] ** 2 } return c / Math.sqrt(p * n * .1875 / 2 * 1) }
    const tone = (i, f) => { let a = 0, b = 0; for (let k = 0; k < .025 * RATE; k++) { a += x[i + k] * Math.cos(2 * Math.PI * f * k / RATE); b += x[i + k] * Math.sin(2 * Math.PI * f * k / RATE) } return a * a + b * b }
    for (let i = 0; i + .5 * RATE < x.length; i += 4) {
      if (at(i) < .5) continue
      let best = i; for (let j = i; j < i + 60; j++) if (at(j) > at(best)) best = j
      let s = 0; for (let b = 0; b < 16; b++) { const p = best + Math.round((.1 + b * .025) * RATE); s = s * 2 + (tone(p, 2400) > tone(p, 1200) ? 1 : 0) }
      found.push({ at: this.zero + best / RATE * 1e9, second: s, like: +at(best).toFixed(2) }); i = best + .3 * RATE
    }
    return found
  }
  /// The same for a film with a plain tone as its mark, at any speed: `fast(t)` is how fast it went then.
  tones(fast) {
    const x = this.heard(), W = 480, f = [3000, 1200, 2400], e = (i, hz, w = W) => { let a = 0, b = 0; for (let k = 0; k < w; k++) { a += x[i + k] * Math.cos(2 * Math.PI * hz * k / RATE); b += x[i + k] * Math.sin(2 * Math.PI * hz * k / RATE) } return (a * a + b * b) / w / w }
    const found = []
    for (let i = 0; i + .2 * RATE < x.length; i += 48) {
      if (e(i, 3000) < .002) continue
      let sum = 0, by = 0, j = i; for (; j < i + .16 * RATE; j += 48) { const v = e(j, 3000); if (v > .0005) { sum += v; by += v * (j + W / 2) } }
      const mid = by / sum, t = this.zero + mid / RATE * 1e9, sp = fast(t); let s = 0
      for (let b = 0; b < 16; b++) { const p = Math.round(mid + (.07 + (b + .5) * .025) / sp * RATE - W / 2); s = s * 2 + (e(p, 2400) > e(p, 1200) ? 1 : 0) }
      found.push({ at: t, second: s, mid: true }); i = j
    }
    return found
  }
  /// Waits until the recording has come this many milliseconds further than now.
  async further(ms) {
    const to = now() + ms * 1e6
    await this.recorded(() => this.bytes > 0 && this.zero + this.bytes / 4 / RATE * 1e9 >= to, ms + 5000)
  }
  after(film, i) { return (this.zero + i / RATE * 1e9 - film.began()) / 1e6 }
  close() { for (const p of this.all.reverse()) p.kill('SIGKILL'); rmSync(this.dir, { recursive: true, force: true }) }
}
/// Plays a file with `clients/sound`. It says where the film is, whenever that changes. `what` is a list like `3000:hold`.
export function play(room, file, what) {
  const p = spawn(process.env.PEEBEE_SOUND ?? join(dirname(fileURLToPath(import.meta.url)), '../build/peebee-sound'), [file, ...what], { env: room.env, stdio: ['ignore', 'pipe', 'inherit'] }); let out = '', gone; p.stdout.on('data', d => { out += d }); p.on('error', e => { gone = e }); p.on('exit', (code, sig) => { gone ??= Error(`the player ended with ${sig ?? code}`) })
  const lines = () => out.trim().split('\n').filter(Boolean).map(l => l.split(' ').map(Number)), at = t => lines().findLast(l => l[0] <= t)
  return { p, lines, began: () => lines()[0][0],
    /// Waits until this many milliseconds after the film began.
    async at(ms) { while (!lines().length) { if (gone) throw gone; await sleep(5) } await sleep(Math.max(0, (lines()[0][0] - now()) / 1e6 + ms)) }, done: new Promise((ok, no) => p.on('error', no).on('exit', (code, sig) => code === 0 ? ok() : no(Error(`the player ended with ${sig ?? code}`)))),
    /// How fast the film went at `t`, and which moment of it the picture showed, in seconds.
    fast: t => at(t)?.[2] ?? 1, shown: t => { const l = at(t); return l && l[1] / 1e6 + (t - l[0]) / 1e9 * l[2] } }
}
/// How far the sound was ahead of the picture at each mark, in milliseconds of the film. Which second it is has to be right too.
export const apart = (marks, film) => marks.map(m => ({ ...m, off: (m.second + (m.mid ? .03 : 0) - film.shown(m.at)) * 1000, after: (m.at - film.began()) / 1e6 }))
/// Where a steady tone of `hz` bends more sharply than it can, in milliseconds after the film began.
export function clicks(room, film, { hz = 220, loud = .5 } = {}) {
  const x = room.heard(), w = 2 * Math.PI * hz / RATE, most = loud * w * w + 2 * loud / 240, found = []
  for (let i = 2; i < x.length; i++) if (Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]) > most) { const t = room.after(film, i); if (!found.length || t - found.at(-1) > 3) found.push(Math.round(t)) }
  for (const at of found.slice(0, 6)) {
    const center = Math.round((at - room.after(film, 0)) * RATE / 1000)
    const samples = x.slice(Math.max(0, center - 480), center + 480)
    console.log('SEAM ' + JSON.stringify([at, most, Buffer.from(samples.buffer).toString('base64')]))
  }
  return found
}
/// From when to when there was sound, in milliseconds after the film began.
export function loud(room, film) {
  const x = room.heard(), out = []; let on = false
  for (let i = 0; i + 240 < x.length; i += 48) { let p = 0; for (let k = 0; k < 240; k++) p = Math.max(p, Math.abs(x[i + k])); if (p > .02 !== on) { on = !on; if (on) out.push([room.after(film, i + 240)]); else out.at(-1).push(room.after(film, i)) } }
  return out
}
