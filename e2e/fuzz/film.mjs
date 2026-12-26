// The core of the Linux player without a window: random jumps, blocks that come late and in any order, helpers that are killed.
//   e2e/run.sh film [--for SECONDS] [--seed N]
// A stand-in helper draws the number that it finds in the film's own bytes, and every picture is looked at (clients/tryout).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../..'), program = join(root, 'build/peebee-try'), dir = mkdtempSync(join(tmpdir(), 'film-')), film = join(dir, 'numbers.film'), helper = join(dir, 'numbers')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : process.argv[i + 1] }
const seconds = +option('for', '60'); let seed = +option('seed', `${Date.now() % 1e9}`)
if (!existsSync(join(root, 'clients/pkg/.commit'))) { console.error('run tools/setup.sh clients first'); process.exit(2) }
// What went wrong once, and is tried every time.
const KEPT = [
  // Blocks for later kept out the one that was needed now, and the film stood still.
  '--seed 12 --blocks 1', '--seed 13 --blocks 2 --press 8', '--seed 14 --blocks 3 --press 15', '--seed 21 --blocks 2 --press 3 --kill 2',
]
let bad = 0, jumps = 0
const go = (args, n) => {
  const r = spawnSync(program, [film, '--helper', helper, '--jumps', `${n}`, ...args.split(' ')], { encoding: 'utf8', timeout: 120000 }), said = r.error ? 'never ends' : r.stderr.trim()
  if (r.status === 0) jumps += n; else { bad++; console.log(`${said}\n  build/peebee-try FILM --helper HELPER --jumps ${n} ${args}`) }
}
try {
  execFileSync('blood', ['build', 'peebee.tryout.main', '-o', program], { cwd: join(root, 'clients'), stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync(process.env.CC ?? 'cc', ['-std=c17', '-O2', '-o', helper, join(root, 'clients/film/try/numbers.c')])
  const FRAMES = 345600, b = Buffer.alloc(FRAMES * 64); for (let i = 0; i < FRAMES; i++) { b.fill(i % 251, i * 64, i * 64 + 64); b.writeUInt32LE(i, i * 64) } writeFileSync(film, b)
  const end = Date.now() + seconds * 1000
  for (const k of KEPT) go(k, 2000)
  // The seed gives the mix as well, so one number repeats all of it.
  for (; Date.now() < end; seed++) {
    let r = seed * 2654435761 >>> 0; const one = (...of) => { r = Math.imul(r ^ r >>> 15, 0x2c1b3c6d) >>> 0; return of[r % of.length] }
    go(`--seed ${seed} --blocks ${one(1, 2, 3, 4, 5, 8, 16, 64)} --press ${one(1, 1, 2, 15)} --hurry ${one(0, 3, 10, 50, 300)} --slow ${one(0, 0, 200, 2000)} --late ${one(0, 0, 5, 30)} --kill ${one(0, 0, 0, 2, 7)}`, 500)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log(`${jumps} jumps without a wrong picture, up to seed ${seed - 1}${bad ? `, and ${bad} runs went wrong` : ''}`)
process.exit(bad ? 1 : 0)
