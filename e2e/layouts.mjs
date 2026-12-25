// Every way in which the server has laid out its database: e2e/layouts.json, oldest first. A test starts with each.
//   node e2e/layouts.mjs           adds the one in server/store.blood, if it is new. Do that in the same commit.
//   node e2e/layouts.mjs --all     finds them all again, in git
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = dirname(dirname(fileURLToPath(import.meta.url))), FILE = join(root, 'e2e/layouts.json'), STORE = 'server/store.blood'
const read = text => { const sql = /const SCHEMA: str = """\n([^]*?)"""/.exec(text)?.[1], shape = /const SHAPE: str = "(\d+)"/.exec(text)?.[1]; return sql && { shape: shape ?? '', sql } }
export const now = () => read(readFileSync(join(root, STORE), 'utf8'))
export const layouts = () => JSON.parse(readFileSync(FILE, 'utf8'))
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const git = (...a) => execFileSync('git', a, { cwd: root, maxBuffer: 1 << 28 }).toString(), all = process.argv.includes('--all') ? [] : layouts(), had = all.length
  const add = (from, l) => { if (l && !all.some(x => x.sql === l.sql && x.shape === l.shape)) all.push({ from, ...l }) }
  if (!had) for (const c of git('log', '--format=%h', '--reverse', '--', STORE).trim().split('\n')) { let text; try { text = git('show', `${c}:${STORE}`) } catch { continue }; add(c, read(text)) }
  add('new', now()); writeFileSync(FILE, `${JSON.stringify(all, null, 1)}\n`); console.log(`${all.length} layouts, ${all.length - had} new`)
}
