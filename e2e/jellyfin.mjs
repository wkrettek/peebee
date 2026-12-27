// Runs the tests that real Jellyfin hasn't passed as they are now, and records those that pass in
// jellyfin-passed. A test is known by a hash of its source. Changing one runs its group, because tests
// in a group build on each other.
//   node jellyfin.mjs          run what is missing
//   node jellyfin.mjs --all    run everything: for a new Jellyfin, or a helper that changed what tests do
//   node jellyfin.mjs --list   only say what is missing, and fail if anything is
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url)), record = join(here, 'jellyfin-passed'), mode = process.argv[2] ?? ''
// A test goes from its first line to the next test, or to the end of its group.
const groups = new Map()
let group = ''
const now = new Map(readFileSync(join(here, 'server.test.mjs'), 'utf8').split(/^(?=  (?:test|T)\(|\}\)|describe\()/m).flatMap(s => {
  group = s.match(/^describe\('([^']*)'/)?.[1] ?? group
  const title = s.match(/^  (?:test|T)\((['"`])((?:\\.|(?!\1).)*)\1/)?.[2].replace(/\\(.)/g, '$1')
  // Jellyfin has nothing like it, and the test says so.
  if (/^.*\{ skip: TARGET !== 'peebee' \}/.test(s)) return []
  if (title) groups.set(title, group)
  return title ? [[title, createHash('sha256').update(s.trimEnd()).digest('hex').slice(0, 16)]] : []
}))
const passed = new Map((existsSync(record) ? readFileSync(record, 'utf8') : '').split('\n').filter(Boolean).map(l => [l.slice(17), l.slice(0, 16)]))
const missing = [...now.keys()].filter(t => mode === '--all' || passed.get(t) !== now.get(t))
if (!missing.length) { console.log(`Jellyfin has passed all ${now.size} tests as they are.`); process.exit(0) }
console.log(`Not yet passed on Jellyfin as they are now:\n${missing.map(t => `  ${t}`).join('\n')}`)
if (mode === '--list') process.exit(1)
const near = new Set(missing.map(t => groups.get(t))), run = [...now.keys()].filter(t => near.has(groups.get(t)))
const args = ['--test', '--test-reporter=spec', ...(run.length < now.size ? run.map(t => `--test-name-pattern=${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) : []), 'server.test.mjs']
const r = spawnSync(process.execPath, args, { cwd: here, env: { ...process.env, TARGET: 'jellyfin' }, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'inherit'] })
if (r.error) throw r.error
process.stdout.write(r.stdout)
const ok = new Set([...r.stdout.matchAll(/^\s*✔ (.*) \([\d.]+ms\)$/gm)].map(m => m[1]))
// A changed test can break the next one in its group, even if that one passed before.
const failed = run.filter(t => !ok.has(t))
// A hook can fail after all the tests passed. Leave the record alone for the retry.
if (r.status !== 0 && !failed.length) process.exit(1)
writeFileSync(record, [...now].filter(([t]) => !failed.includes(t)).map(([t, h]) => `${h} ${t}\n`).join(''))
if (failed.length) { console.log(`Jellyfin did not pass:\n${failed.map(t => `  ${t}`).join('\n')}`); process.exit(1) }
console.log('Recorded in e2e/jellyfin-passed. Commit it with the tests.')
