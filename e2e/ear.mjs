// What is really heard: a sound server of its own, without a sound card, and a recording of it.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
export class Room {
  constructor() { this.dir = mkdtempSync(join(tmpdir(), 'ear-')); mkdirSync(join(this.dir, 'run'), { mode: 0o700 }); this.env = { ...process.env, HOME: this.dir, XDG_RUNTIME_DIR: this.dir, PULSE_RUNTIME_PATH: join(this.dir, 'run'), PULSE_SERVER: `unix:${this.dir}/native` } }
  async open() {
    const env = { ...this.env }; delete env.PULSE_SERVER
    this.server = spawn('pulseaudio', ['-n', '--daemonize=no', '--exit-idle-time=-1', '--use-pid-file=no', '--log-target=stderr', '-L', 'module-null-sink sink_name=a rate=48000', '-L', `module-native-protocol-unix auth-anonymous=1 socket=${this.dir}/native`], { env, stdio: ['ignore', 'ignore', process.env.LOUD ? 'inherit' : 'ignore'] })
    while (!existsSync(join(this.dir, 'native'))) await sleep(20)
    return this
  }
  /// Records from now on. A piece can only come late, never early, so the earliest one says when the first frame was.
  async listen(sink = 'a') {
    this.parts = []; let bytes = 0; this.zero = Infinity
    this.rec = spawn('parec', ['--latency-msec=10', '--format=float32le', '--rate=48000', '--channels=1', '-d', sink + '.monitor'], { env: this.env })
    await new Promise(ok => this.rec.stdout.on('data', d => { const t = now(); this.parts.push(d); bytes += d.length; this.zero = Math.min(this.zero, t - bytes / 4 / RATE * 1e9); ok() }))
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
    for (let i = 0; i + .6 * RATE / .5 < x.length; i += 48) {
      if (e(i, 3000) < .002) continue
      let sum = 0, by = 0, j = i; for (; j < i + .16 * RATE; j += 48) { const v = e(j, 3000); if (v > .0005) { sum += v; by += v * (j + W / 2) } }
      const mid = by / sum, t = this.zero + mid / RATE * 1e9, sp = fast(t); let s = 0
      for (let b = 0; b < 16; b++) { const p = Math.round(mid + (.07 + (b + .5) * .025) / sp * RATE - W / 2); s = s * 2 + (e(p, 2400) > e(p, 1200) ? 1 : 0) }
      found.push({ at: t, second: s, mid: true }); i = j
    }
    return found
  }
  close() { this.rec?.kill(); this.server?.kill(); rmSync(this.dir, { recursive: true, force: true }) }
}
/// Runs the trial program and gives back what it said about the film.
export function play(bin, room, file, what) {
  const p = spawn(bin, [file, ...what], { env: room.env, stdio: ['ignore', 'pipe', 'inherit'] }); let out = ''; p.stdout.on('data', d => { out += d })
  return { p, done: new Promise(ok => p.on('exit', (code, sig) => ok({ code, sig, lines: out.trim().split('\n').map(l => l.split(' ').map(Number)) }))) }
}
/// Which moment of the film the picture showed at `t`, in seconds.
export const shown = (lines, t) => { const l = lines.findLast(l => l[0] <= t); return l && (l[1] / 1e6 + (t - l[0]) / 1e9 * l[2]) }
