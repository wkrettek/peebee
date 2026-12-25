// Compares the saved measurements with their targets, with Jellyfin, and with our own best.
// A result more than 10% worse than our best fails, even inside its target. --keep saves new bests.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLIENT_TARGETS, JUMP_TARGETS, TARGETS } from './targets.mjs'
const at = n => join(dirname(fileURLToPath(import.meta.url)), 'results', n), read = n => existsSync(at(n)) ? JSON.parse(readFileSync(at(n), 'utf8')) : null
const keep = process.argv.includes('--keep')
const line = (...c) => console.log(c.map((x, i) => i === 1 ? x.padEnd(34) : String(x).padStart(i ? 10 : 8)).join(' '))
function compare(name, targets, ours, theirs, floor, bests) {
  if (ours && [theirs, floor].some(f => f.cpu !== ours.cpu)) { console.error(`These are from different machines (${theirs.cpu}; ${ours.cpu}), so they can't be compared. Measure all of them on one.`); process.exit(2) }
  const best = read(bests) ?? {}; let bad = 0
  line('', name, 'Jellyfin', 'target', 'ours', 'gain')
  for (const { id, what, key, limit, more, noise = 0.05 } of targets) {
    const goal = limit(floor.floor[key]), them = theirs.results[key], us = ours?.results[key]
    if (us === undefined) { bad++; line(id, what, them, goal, '-', ''); continue }
    const good = more ? us >= goal : us <= goal, worse = best[key] !== undefined && (more ? us < best[key] * 0.9 : us > best[key] * 1.1 + noise)
    if (!good || worse) bad++
    line(id, what, them, goal, us, `${(more ? us / them : them / Math.max(us, 0.001)).toFixed(1)}x${good ? '' : '  MISSED'}${worse ? `  WORSE than ${best[key]}` : ''}`)
    if (!worse && (best[key] === undefined || (more ? us > best[key] : us < best[key]))) best[key] = us
  }
  if (keep && ours) writeFileSync(at(bests), JSON.stringify(best, null, 2) + '\n')
  console.log(ours ? `${bad} of ${targets.length} not good enough\n` : 'Peebee has not been measured yet\n')
  return bad
}
const ours = read('peebee.json'), theirs = read('jellyfin.json'), least = read('client-floor.json')
const bad = compare('the server', TARGETS, ours, theirs, ours ?? theirs, 'best.json')
  + compare('the web client', CLIENT_TARGETS, read('client-peebee.json'), read('client-jellyfin.json'), { ...least, floor: least.results }, 'client-best.json')
  + ['web', 'native'].reduce((n, c) => n + compare(`jumps, ${c}, ms`, JUMP_TARGETS, read(`jump-${c}.json`), read('jump-jellyfin.json'), { ...read('jump-jellyfin.json'), floor: {} }, `jump-${c}-best.json`), 0)
process.exit(bad ? 1 : 0)
