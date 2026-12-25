// A disk that fails when it is told to, under every server that starts after this.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FAULTS = { full: 'f', broken: 'b', unreadable: 'r', 'read-only': 'p', 'no handles': 'o', hanging: 'h' }
/// Gives a function that says what fails from now on, and how many of 100 calls do. Without a name, nothing does.
/// With `all`, it fails for ffmpeg as well. `hanging` only goes for what is below the folder that HANGS names.
export function failingDisk() {
  const dir = mkdtempSync(join(tmpdir(), 'disk-')), control = join(dir, 'control'), library = join(dir, 'faults.so')
  execFileSync('gcc', ['-shared', '-fPIC', '-O2', '-o', library, join(dirname(fileURLToPath(import.meta.url)), 'faults.c'), '-ldl'])
  writeFileSync(control, Buffer.alloc(2)); process.env.FAULTS = control; process.env.LD_PRELOAD = library
  return (what, percent = 100, all = false) => writeFileSync(control, Buffer.from([what ? FAULTS[what].charCodeAt(0) & (all ? ~32 : ~0) : 0, percent]), { flag: 'r+' })
}
