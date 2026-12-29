// Breaks the server on purpose, one small change at a time, and lists the breaks that no test notices.
//
//   . ~/.peebee/env && node tools/mutate.mjs [--for SECONDS] [--seed N] [--again] [FILE ...]
//   node tools/mutate.mjs --list [FILE ...]      what it would change
//   node tools/mutate.mjs --e2e [FILE ...]       whether the end-to-end tests notice it alone, a minute a change
//   node tools/mutate.mjs --quick [FILE ...]     what the file's own unit tests don't notice, in minutes
//
// FILE is such as `guard` for server/guard.blood, or `guard:20-90` for some of its lines. It works in a copy, so you can go
// on editing. What it has tried is kept in ~/.peebee/mutate/tried, and the next run goes on from there; --again starts afresh.
// Each break that got past everything is needless code, or a line that an end-to-end test should have. AGENTS.md says
// when it is worth a unit test. One that is none of these goes in tools/mutate-fine with the reason.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..'), home = join(process.env.PEEBEE_TOOLS ?? join(process.env.HOME, '.peebee'), 'mutate')
const args = process.argv.slice(2), files = []; let seconds = 600, seed = Date.now() % 1e6, list = false, again = false, quick = false, e2e = false
while (args.length) { const a = args.shift(); if (a === '--for') seconds = +args.shift(); else if (a === '--seed') seed = +args.shift(); else if (a === '--list') list = true; else if (a === '--again') again = true; else if (a === '--quick') quick = true; else if (a === '--e2e') e2e = true; else files.push(a) }

/** The tests most likely to notice a change to a file. They only go first: in the end all of them run. */
const AREAS = { api: 'AUTH LIMIT USER BROWSE', auth: 'AUTH', users: 'USER', guard: 'AUTH', rights: 'LIMIT USER', art: 'IMG', apps: 'SYS', tracks: 'PLAY PICK HLS', previews: 'IMG', environment: 'LIB', scan: 'LIB SHOW', names: 'LIB SHOW', beside: 'SUBS', store: 'WATCH LIB USER SYS', watch: 'WATCH', first: 'PICK', pick: 'PICK HLS',
  hls: 'HLS SUBS', media: 'HLS SUBS', keys: 'HLS', cues: 'SUBS', files: 'PLAY', serve: 'PLAY SYS', browse: 'BROWSE SHOW', dto: 'BROWSE SHOW IMG', ready: 'BROWSE', pictures: 'IMG', live: 'LIVE', notice: 'LIB', header: 'LIB PICK', probe: 'LIB PICK' }

/** The code with the inside of comments, strings and characters blanked out. Every place stays where it was. */
function bare(s) {
  const out = [...s], blank = i => { if (out[i] !== '\n') out[i] = ' ' }
  const text = i => { // from after the opening quote to after the closing one
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\\') { blank(i); blank(i + 1); i += 2 }
      else if (s[i] === '$' && s[i + 1] === '{') { blank(i); blank(i + 1); i = code(i + 2, true) }
      else blank(i++)
    }
    return i + 1
  }
  const code = (i, inside) => {
    for (let deep = 0; i < s.length;) {
      if (s[i] === '/' && s[i + 1] === '/') while (i < s.length && s[i] !== '\n') blank(i++)
      else if (s[i] === '"') i = text(i + 1)
      else if (s[i] === "'" && /^'(\\.[^']*|[^\\'])'/.test(s.slice(i, i + 12))) { const n = s.slice(i, i + 12).match(/^'(\\.[^']*|[^\\'])'/)[0].length; for (let k = 1; k < n - 1; k++) blank(i + k); i += n }
      else { if (s[i] === '{') deep++; if (s[i] === '}') { if (inside && deep === 0) { blank(i); return i + 1 } deep-- } i++ }
    }
    return i
  }
  code(0, false); return out.join('')
}

const SWAPS = [[/ == /g, ' != '], [/ != /g, ' == '], [/ < /g, ' <= '], [/ <= /g, ' < '], [/ > /g, ' >= '], [/ >= /g, ' > '], [/ && /g, ' || '], [/ \|\| /g, ' && '], [/ \+ /g, ' - '], [/ - /g, ' + '], [/ \+= /g, ' -= '], [/ -= /g, ' += '],
  [/\btrue\b/g, 'false'], [/\bfalse\b/g, 'true'], [/(?<=[ (])!(?=[a-z(])/g, ''], [/(?<![.\w])\d[\d_]*\b(?![\w.])/g, m => String(BigInt(m.replaceAll('_', '')) + 1n)], [/\.any\(/g, '.all('], [/\.max\(/g, '.min('], [/\.min\(/g, '.max(']]

/** Every single change to a file, as { file, line, was, now, whole }. */
function changes(file) {
  const all = readFileSync(join(repo, file), 'utf8').split('\n'), code = bare(all.join('\n')).split('\n'), out = []; let testing = false
  // What stands among the tests at a file's end is only there for them.
  const open = code.findLastIndex(c => /^pub /.test(c)), end = code.findIndex((c, n) => n > open && /^test /.test(c))
  code.forEach((c, n) => {
    if (end >= 0 && n > end) return
    if (/^test /.test(c)) testing = true
    // A limit or a delay that is slightly different is no mistake that a test should see.
    if (!testing && c.trim() && !/^(priv |pub )?const /.test(c)) {
      const add = now => out.push({ file, line: n + 1, was: all[n].trim(), now: now.trim() || '(nothing)', whole: now })
      for (const [from, to] of SWAPS) for (const m of c.matchAll(from)) add(all[n].slice(0, m.index) + (typeof to === 'string' ? to : to(m[0])) + all[n].slice(m.index + m[0].length))
      // A call that stands alone, or a statement that sets something.
      const t = c.trim(); if ((/^[a-z_][\w.]*\(.*\)\??$/.test(t) || /^(let _ = |[a-z_][\w.]* [+-]?= ).*[^{(,]$/.test(t) || /^(return|break|continue)$/.test(t)) && [...t].reduce((d, x) => d + ('({['.includes(x) ? 1 : ')}]'.includes(x) ? -1 : 0), 0) === 0) add('')
    }
    if (testing && c === '}') testing = false
  })
  return out
}

const names = files.length ? files : Object.keys(AREAS)
const every = names.flatMap(f => { const [, name, from, to] = f.match(/^(\w+)(?::(\d+)-(\d+))?$/); return changes(`server/${name}.blood`).filter(m => !from || m.line >= +from && m.line <= +to) }), key = m => `${m.file} | ${m.was} | ${m.now}`
const fine = new Set(readFileSync(join(repo, 'tools/mutate-fine'), 'utf8').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split(' | ').slice(0, 3).join(' | ')))
if (list) { for (const m of every) console.log(`${m.file}:${m.line}  ${m.was}  ->  ${m.now}`); console.log(`${every.length} changes`); process.exit() }

const copy = join(home, 'copy'), tried = join(home, 'tried'); mkdirSync(home, { recursive: true }); if (again) rmSync(tried, { force: true })
const before = new Set(existsSync(tried) ? readFileSync(tried, 'utf8').split('\n').map(l => l.split(' | ').slice(1).join(' | ')) : [])
for (const f of ['server', 'e2e', 'tools', 'docs', 'SPEC.md', ...readdirSync(repo).filter(f => /\.(blood|lock)$/.test(f))]) { rmSync(join(copy, f), { recursive: true, force: true }); cpSync(join(repo, f), join(copy, f), { recursive: true }) }
// Working out a password's hash is most of what the tests wait for, so here it is made easier. USER-6 deletes someone 30 ms
// after they began to change theirs, so it can't be made much easier.
{ const f = join(copy, 'server/auth.blood'), s = readFileSync(f, 'utf8'), easy = s.replace('ROUNDS: u32 = 210000', 'ROUNDS: u32 = 70000').replace('"210000.', '"70000.'); if (easy.includes('210000')) throw Error('the rounds in auth.blood have moved'); writeFileSync(f, easy) }
const env = { ...process.env, PEEBEE: join(copy, 'mutant') }; for (const v of Object.keys(env)) if (v.startsWith('NODE_TEST')) delete env[v]
const blood = (...a) => spawnSync('blood', a, { cwd: copy, env, encoding: 'utf8', timeout: 300000 })
const build = () => /ok: built/.test((r => r.stdout + r.stderr)(blood('build', 'peebee.main', '--dev', '-o', 'mutant')))
// The tests start servers, and a change may make one that no longer stops when asked.
let group; const endAll = signal => { if (group) try { process.kill(-group, signal) } catch {} }
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { endAll('SIGKILL'); process.exit(1) })
/** Runs tests until one fails, and returns its name. A test that hangs has noticed too. */
const firstFailure = (areas = []) => new Promise(done => {
  const p = spawn('e2e/run.sh', ['peebee', ...areas], { cwd: copy, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] }); let out = '', name, last; group = p.pid
  const stop = why => { if (name) return; name = why; endAll('SIGTERM'); last = setTimeout(() => endAll('SIGKILL'), 3000) }
  let timer; const wait = () => { clearTimeout(timer); timer = setTimeout(() => stop('it hangs'), 60000) }; wait()
  p.stdout.on('data', d => { wait(); out += d; const m = out.match(/✖ ([^\n]*?) \(/); if (m) stop(m[1]) })
  p.on('close', code => { clearTimeout(timer); clearTimeout(last); endAll('SIGKILL'); group = null; done(name ?? (code ? 'the tests stopped' : null)) })
})
/** A failure in another area may be chance, so that test has to fail twice. */
const elsewhere = async () => { const first = await firstFailure(), id = first?.match(/[A-Z]+-\d+/)?.[0]; if (!id || (await firstFailure([id]))) return first; console.log(`        ${first} failed once, and then passed`); return null }
const unit = () => { const r = blood('test', '--all-reaching', '-x'), o = r.stdout + r.stderr; return / failed=0/.test(o) ? null : 'a unit test' }

let random = seed; const rnd = n => { random = (random * 1103515245 + 12345) % 2147483648; return Math.floor(random / 2147483648 * n) }
const todo = every.filter(m => !before.has(key(m)) && !fine.has(key(m)))
console.log(`${every.length} possible changes, ${todo.length} left to try. Seed ${seed}.`)
blood('pkg', 'fetch'); if (!build()) throw Error("the code doesn't build even without a change")
const sound = createHash('sha256'); for (const d of ['server', 'e2e']) for (const f of readdirSync(join(copy, d)).filter(f => /\./.test(f)).sort()) sound.update(readFileSync(join(copy, d, f)))
const passed = join(home, 'passed'), now = sound.digest('hex')
if (!quick && (!existsSync(passed) || readFileSync(passed, 'utf8') !== now)) { const wrong = (await firstFailure()) ?? unit(); if (wrong) throw Error(`fails even without a change: ${wrong}`); writeFileSync(passed, now) }

const end = Date.now() + seconds * 1000, count = { noticed: 0, missed: 0, unbuilt: 0 }
/** Makes one change, has `look` see to it, and takes it back. */
const changed = async (m, look) => { const file = join(copy, m.file), good = readFileSync(file, 'utf8'), lines = good.split('\n'); lines[m.line - 1] = m.whole; writeFileSync(file, lines.join('\n')); try { return await look() } finally { writeFileSync(file, good) } }
const say = (m, what, by) => { count[what]++; appendFileSync(tried, `${what} | ${key(m)}\n`); if (what === 'missed' || by && !quick) console.log(`${what === 'missed' ? 'MISSED ' : 'noticed'} ${m.file}:${m.line}  ${m.was}  ->  ${m.now}${by ? `   (${by})` : ''}`) }
// A file's own unit tests take a second, and all the others a minute or more. So those go first, for every change.
if (!e2e) for (const f of new Set(todo.map(m => m.file))) { const r = blood('test', '--engine', 'vm', '-x', f), o = r.stdout + r.stderr; if (/ failed=[1-9]|\] rejected /.test(o)) throw Error(`the tests in ${f} fail even without a change:\n${o}`) }
for (let n = todo.length - 1; !e2e && n >= 0 && Date.now() < end; n--) {
  const m = todo[n], own = () => { const r = blood('test', '--engine', 'vm', '-x', m.file); return r.stdout + r.stderr }
  const said = await changed(m, own), what = / failed=[1-9]/.test(said) ? 'noticed' : /\] rejected /.test(said) ? 'unbuilt' : null
  if (what) { say(m, what); todo.splice(n, 1) } else if (quick) console.log(`${m.file}:${m.line}  ${m.was}  ->  ${m.now}`)
}
if (!e2e) console.log(`${count.noticed} noticed by the files' own unit tests, ${todo.length} not.`); if (quick) process.exit()
while (todo.length && Date.now() < end) {
  const m = todo.splice(rnd(todo.length), 1)[0]; let by = null, what = 'unbuilt'
  await changed(m, async () => { if (build()) { const areas = (AREAS[m.file.match(/(\w+)\.blood/)[1]] ?? '').split(' ').filter(Boolean); by = (await firstFailure(areas)) ?? (e2e ? null : unit()) ?? (await elsewhere()); what = by ? 'noticed' : 'missed' } })
  say(m, what, by)
}
console.log(`${count.noticed} noticed, ${count.missed} missed, ${count.unbuilt} that the compiler refused. ${todo.length} left.`)
