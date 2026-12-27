// Our apps against a server that answers oddly: fields missing or of another kind, half an answer, HTML,
// answers late, twice or in the wrong order, while somebody presses anything.
//   e2e/run.sh answers [--for SECONDS] [--seed N] [--round N] [--honest | --servers]
// With --honest the server is only slow and loses some answers, and the screen has to end up showing what it has.
// With --servers there are several, which swap addresses, vanish and answer with rubbish, and the file with the sign-ins is
// damaged now and then. No sign-in may go to another server than its own, and none may be forgotten.
// It runs the code that all our apps share, without a window (clients/odd), about 150 rounds a second.
// --round repeats one round of a seed and says what happens in it.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '../..'), program = join(root, 'build/odd')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : process.argv[i + 1] }
const seed = option('seed', `${Date.now() % 1e9}`), seconds = option('for', '60'), round = option('round', '')
const kind = ['honest', 'servers'].find(k => process.argv.includes(`--${k}`)), mode = kind ? [kind === 'honest' ? '--truth' : '--servers', '1'] : [], again = `e2e/run.sh answers${kind ? ` --${kind}` : ''} --seed ${seed}`
if (!existsSync(join(root, 'clients/pkg/.commit'))) { console.error('run tools/setup.sh clients first'); process.exit(2) }
execFileSync('blood', ['build', 'peebee.odd.main', '-o', program], { cwd: join(root, 'clients'), stdio: ['ignore', 'ignore', 'inherit'] })
const run = args => { const r = spawnSync(program, args, { encoding: 'utf8', maxBuffer: 1 << 30, timeout: (+seconds + 60) * 1000 }); return { ...r, lines: r.stderr.split('\n') } }

if (round) { const r = run(['--seed', seed, '--round', round, ...mode]); console.log(r.stderr); process.exit(r.status ?? 1) }
const r = run(['--seed', seed, '--for', seconds, ...mode])
let at = ''
for (const l of r.lines) {
  if (/^round \d+$/.test(l)) at = l.slice(6)
  else if (/^wrong |^blood trap/.test(l)) console.log(`${l}\n  ${again} --round ${at}`)
}
if (r.error) console.log(`round ${at} never ends\n  ${again} --round ${at}`)
console.log(`${at || 0} rounds with --seed ${seed}`)
process.exit(r.status === 0 && +at > 0 ? 0 : 1)
