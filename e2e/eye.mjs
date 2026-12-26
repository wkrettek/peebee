// Reads the numbers of the films in films.mjs from a screen, and presses keys and buttons at known moments.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { sleep, until } from './lib.mjs'

/// Watches a screen and presses, with eye.c, which is built when it has changed.
const root = dirname(dirname(fileURLToPath(import.meta.url))), eye = join(root, 'build/eye')
if (!existsSync(eye) || statSync(eye).mtimeMs < statSync(join(root, 'e2e/eye.c')).mtimeMs) execFileSync('cc', ['-O2', '-o', eye, join(root, 'e2e/eye.c'), ...['xcb', 'xcb-damage', 'xcb-shm', 'xcb-xtest', 'xcb-keysyms', 'X11'].map(l => `-l${l}`)], { stdio: 'inherit' })
export class Eye {
  static async open(display) {
    const e = new Eye(); e.seen = []; e.presses = []; e.ups = []; e.kid = spawn(eye, { env: { ...process.env, DISPLAY: display }, stdio: ['pipe', 'pipe', 'inherit'] })
    createInterface({ input: e.kid.stdout }).on('line', l => { const [what, t, a, b] = l.split(' '); if (what === 'seen') e.seen.push({ t: +t, top: +a, bottom: +b }); else if (what === 'press') e.presses.push(+t); else if (what === 'up') e.ups.push(+t); else if (what === 'ready') e.ready = true })
    await until('the eye', () => e.ready, 5000); return e
  }
  tell(...lines) { this.kid.stdin.write(lines.join('\n') + '\n') }
  /// Does something that presses once, and gives the moment of it.
  async press(...lines) { const n = this.presses.length; this.tell(...lines); await until('the press', () => this.presses.length > n, 2000); return this.presses[n] }
  /// Waits until no other picture has come for `ms`.
  async still(ms = 400, most = 15000) { const end = performance.now() + most; for (let n = -1; ;) { const now = this.seen.length; if (now === n) return; n = now; await sleep(ms); if (performance.now() > end) throw Error('the picture never stands still') } }
  close() { this.kid.kill() }
}
