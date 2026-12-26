// Fails unless every behaviour in SPEC.md has a test, every test cites a behaviour that exists, and
// access.mjs says of every call who may make it.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLIENT_TARGETS, JUMP_TARGETS, TARGETS } from '../perf/targets.mjs'
import { CALLS, unlisted } from './access.mjs'
import { unexplainedSleeps } from './check-sleeps.mjs'
const here = dirname(fileURLToPath(import.meta.url)), ID = /\b[A-Z]+-\d+\b/g
const spec = [...readFileSync(join(here, '../SPEC.md'), 'utf8').matchAll(/^\| ([A-Z]+-\d+) \|/gm)].map(m => m[1])
const bad = spec.filter((id, i) => spec.indexOf(id) !== i).map(id => `${id} is in SPEC.md twice`)
const tested = new Set([...TARGETS, ...CLIENT_TARGETS, ...JUMP_TARGETS].map(t => t.id))
for (const id of tested) if (!spec.includes(id)) bad.push(`perf/targets.mjs: ${id} is not in SPEC.md`)
for (const f of readdirSync(here).filter(f => f.endsWith('.test.mjs'))) {
  const source = readFileSync(join(here, f), 'utf8')
  bad.push(...unexplainedSleeps(f, source))
  for (const [, , title] of source.matchAll(/^\s*(?:test|T|(?:scenario|unset))\((['"`])((?:\\.|(?!\1).)*)\1/gm)) {
    const ids = title.match(ID) ?? []
    if (!ids.length) bad.push(`${f}: "${title}" cites no behaviour`)
    for (const id of ids) { tested.add(id); if (!spec.includes(id)) bad.push(`${f}: ${id} is not in SPEC.md`) }
  }
}
for (const id of spec) if (!tested.has(id)) bad.push(`${id} has no test`)
bad.push(...unlisted(join(here, '../server')))
if (bad.length) { console.error(bad.join('\n')); process.exit(1) }
console.log(`${spec.length} behaviours, all tested. ${Object.keys(CALLS).length} calls, each with who may make it.`)
