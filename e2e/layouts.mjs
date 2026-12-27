// One file per database layout, named by its shape and SQL so branches can add them independently.
//   node e2e/layouts.mjs           adds the current layout. Commit the new file with server/store.blood.
//   node e2e/layouts.mjs --all     also adds any missing layouts from git, including merged branches.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = dirname(dirname(fileURLToPath(import.meta.url))), dir = join(root, 'e2e/layouts'), STORE = 'server/store.blood'
const read = text => { const sql = /const SCHEMA: str = """\n([^]*?)"""/.exec(text)?.[1], shape = /const SHAPE: str = "(\d+)"/.exec(text)?.[1]; return sql && { shape: shape ?? '', sql } }
export function now() {
  const layout = read(readFileSync(join(root, STORE), 'utf8'))
  if (!layout) throw Error(`no SCHEMA in ${STORE}`)
  return layout
}
const name = ({ shape, sql }) => createHash('sha256').update(JSON.stringify([shape, sql])).digest('hex').slice(0, 16) + '.json'
const files = () => readdirSync(dir).filter(f => f.endsWith('.json')).sort()

// Two branches can give their layouts the same place. Break ties by filename, with today's layout always last.
export function layouts() {
  const current = name(now())
  return files().map(f => {
    const { order, ...layout } = JSON.parse(readFileSync(join(dir, f), 'utf8'))
    if (name(layout) !== f) throw Error(`the layout in ${f} has changed`)
    return { order: f === current ? Infinity : order, layout }
  }).sort((a, b) => a.order - b.order).map(entry => entry.layout)
}

// Read all versions in one go. Git gives each file's length in bytes, then the file and a newline.
function history(add) {
  const commits = execFileSync('git', ['log', '--reverse', '--full-history', '--simplify-merges', '--format=%h', '--', STORE], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
  const input = commits.map(c => `${c}:${STORE}\n`).join('')
  const data = execFileSync('git', ['cat-file', '--batch=%(objectsize)'], { cwd: root, input, maxBuffer: 1 << 28 })
  let at = 0
  for (const c of commits) {
    const end = data.indexOf(10, at), header = data.toString('utf8', at, end)
    at = end + 1
    if (header.endsWith(' missing')) continue
    add(c, read(data.toString('utf8', at, at + Number(header))))
    at += Number(header) + 1
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(dir, { recursive: true })
  const known = new Set(files()), had = known.size
  const add = (from, l) => {
    if (!l) return
    const f = name(l)
    if (known.has(f)) return
    writeFileSync(join(dir, f), JSON.stringify({ order: known.size, from: from ?? f, ...l }, null, 2) + '\n', { flag: 'wx' })
    known.add(f)
  }
  if (!had || process.argv.includes('--all')) history(add)
  add(null, now())
  console.log(`${known.size} layouts, ${known.size - had} new`)
}
