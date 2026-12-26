// A disk that fails when it is told to, under every server that starts after this.
import { execFileSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FAULTS = { full: 'f', broken: 'b', unreadable: 'r', 'read-only': 'p', 'no handles': 'o', hanging: 'h', 'no watches': 'w', slow: 's' }
/// Gives a function that says what fails from now on, and how many of 100 calls do. Without a name, nothing does.
/// With `all`, it fails for ffmpeg as well. `slow` fails nothing, but whatever is saved takes 0.2 s more. `hanging` only goes for what is below the folder that HANGS names, which
/// the server takes for a network drive.
export function failingDisk() {
  const dir = mkdtempSync(join(tmpdir(), 'disk-')), control = join(dir, 'control'), library = join(dir, 'faults.so')
  execFileSync('gcc', ['-shared', '-fPIC', '-O2', '-o', library, join(dirname(fileURLToPath(import.meta.url)), 'faults.c'), '-ldl'])
  writeFileSync(control, Buffer.alloc(16)); process.env.FAULTS = control; process.env.LD_PRELOAD = library
  return (what, percent = 100, all = false) => writeFileSync(control, Buffer.from([what ? FAULTS[what].charCodeAt(0) & (all ? ~32 : ~0) : 0, percent]), { flag: 'r+' })
}
/// Has the server's clock go wrong by so many seconds, from now on. Call [[failingDisk]] first.
export function wrongClock(seconds) { const b = Buffer.alloc(8), f = openSync(process.env.FAULTS, 'r+'); b.writeBigInt64LE(BigInt(seconds)); writeSync(f, b, 0, 8, 8); closeSync(f) }
