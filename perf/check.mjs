// Compares the saved measurements with their targets, with Jellyfin, and with our own best.
// A result more than 10% worse than our best fails, even inside its target. --keep saves new bests.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { TARGETS } from './targets.mjs'
const at = n => join(dirname(fileURLToPath(import.meta.url)), 'results', n), read = n => existsSync(at(n)) ? JSON.parse(readFileSync(at(n), 'utf8')) : null
const ours = read('peebee.json'), theirs = read('jellyfin.json'), best = read('best.json') ?? {}
if (ours && ours.cpu !== theirs.cpu) { console.error(`These are from different machines (${theirs.cpu}; ${ours.cpu}), so they can't be compared. Measure both on one.`); process.exit(2) }
let bad = 0
const line = (...c) => console.log(c.map((x, i) => i === 1 ? x.padEnd(34) : String(x).padStart(i ? 10 : 8)).join(' '))
line('', 'measurement', 'Jellyfin', 'target', 'ours', 'gain')
for (const { id, what, key, limit, more } of TARGETS) {
  const goal = limit((ours ?? theirs).floor[key]), them = theirs.results[key], us = ours?.results[key]
  if (us === undefined) { bad++; line(id, what, them, goal, '-', ''); continue }
  const good = more ? us >= goal : us <= goal, worse = best[key] !== undefined && (more ? us < best[key] * 0.9 : us > best[key] * 1.1 + 0.05)
  if (!good || worse) bad++
  line(id, what, them, goal, us, `${(more ? us / them : them / Math.max(us, 0.001)).toFixed(1)}x${good ? '' : '  MISSED'}${worse ? `  WORSE than ${best[key]}` : ''}`)
  if (!worse && (best[key] === undefined || (more ? us > best[key] : us < best[key]))) best[key] = us
}
if (process.argv.includes('--keep') && ours) writeFileSync(at('best.json'), JSON.stringify(best, null, 2) + '\n')
console.log(ours ? `${bad} of ${TARGETS.length} not good enough` : 'Peebee has not been measured yet')
process.exit(bad ? 1 : 0)
