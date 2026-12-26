// Measures one server on a library of 2,000 films: node perf/bench.mjs jellyfin|peebee [STAGE,...]
// Compare two builds: node perf/bench.mjs ab REF_OR_BINARY REF_OR_BINARY [STAGE,...]
// Measure the noise:  node perf/bench.mjs noise REF_OR_BINARY [STAGE,...]
// A binary is an absolute path to an already-built Peebee executable.
// Both run eight times without changing the saved measurements.
// Stages: scan idle start answers files hls. Naming some runs only those, and keeps the other saved
// results. Every number is saved as soon as it is known. A full run takes about 7 minutes on Jellyfin.
// The server is pinned to one core and the load to another, so runs are comparable.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { accessSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { cpus, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const target = process.argv[2]
const STAGES = ['scan', 'idle', 'start', 'answers', 'files', 'hls']
if (target === 'ab' || target === 'noise') {
  await compare(target === 'noise', process.argv.slice(3))
  process.exit(0)
}
const only = process.argv[3]?.split(',') ?? STAGES
if (!['jellyfin', 'peebee'].includes(target) || only.some(s => !STAGES.includes(s))) { console.error(`usage: node perf/bench.mjs jellyfin|peebee [${STAGES.join(',')}]`); process.exit(2) }
const want = s => only.includes(s)
process.env.TARGET = target
const { Api, MEDIA, addLibrary, finishSetup, sleep, until } = await import('../e2e/lib.mjs')
const { Server } = await import('../e2e/server.mjs')
// Only these stages depend on the size of the library.
const FULL = ['scan', 'idle', 'start', 'answers'].some(want), FILMS = FULL ? 2000 : 10, SECS = Number(process.env.BENCH_SECS ?? 5)
const saved = process.env.BENCH_OUTPUT ?? join(here, `results/${target}.json`), dir = mkdtempSync(join(tmpdir(), 'bench-'))
const out = existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : { target, films: 2000, cpu: '', results: {}, floor: {} }
if (out.cpu && out.cpu !== cpus()[0].model) throw Error(`the saved results are from another machine (${out.cpu}): measure everything again, starting with jellyfin`)
out.cpu = cpus()[0].model; mkdirSync(dirname(saved), { recursive: true })
const note = (k, v, floor) => { out.results[k] = v; if (floor !== undefined) out.floor[k] = floor; writeFileSync(saved, JSON.stringify(out, null, 2) + '\n'); console.log(`${k.padEnd(34)} ${String(v).padStart(12)}${floor === undefined ? '' : `   floor ${floor}`}`) }
const round = (n, d = 2) => +n.toFixed(d)

// --- what a process has cost so far -------------------------------------------------------------
const tick = +execFileSync('getconf', ['CLK_TCK'])
const cpu = pid => { const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return (+f[11] + +f[12]) / tick }
const field = (file, re) => +(readFileSync(file, 'utf8').match(re)?.[1] ?? 0)
const pss = pid => round(field(`/proc/${pid}/smaps_rollup`, /^Pss:\s+(\d+)/m) / 1024, 1)
// Per thread, because threads that end take their counts with them.
const wakeups = pid => new Map(readdirSync(`/proc/${pid}/task`).map(t => { try { return [t, field(`/proc/${pid}/task/${t}/status`, /^voluntary_ctxt_switches:\s+(\d+)/m)] } catch { return [t, 0] } }))
const woken = (from, to) => [...to].reduce((n, [t, c]) => n + c - (from.get(t) ?? 0), 0)
const pin = (pid, core) => execFileSync('taskset', ['-a', '-cp', String(core), String(pid)], { stdio: 'ignore' })

// --- load ---------------------------------------------------------------------------------------
const ms = s => { const m = s.match(/^([\d.]+)(us|ms|s|m)$/); if (!m) throw Error(`wrk gave no latency: ${s}`); return +m[1] * { us: 0.001, ms: 1, s: 1000, m: 60000 }[m[2]] }
function load(url, { conns = 8, secs = SECS, headers = [] } = {}) {
  const r = spawnSync('taskset', ['-c', '1', 'wrk', '-t1', `-c${conns}`, `-d${secs}s`, '--latency', '--timeout', '20s', ...headers.flatMap(h => ['-H', h]), url], { encoding: 'utf8' })
  if (/Non-2xx/.test(r.stdout) || r.status) throw Error(`load on ${url} failed:\n${r.stdout}${r.stderr}`)
  const pick = p => ms(r.stdout.match(new RegExp(`^\\s+${p}%\\s+(\\S+)`, 'm'))?.[1] ?? r.stdout), bytes = r.stdout.match(/Transfer\/sec:\s+([\d.]+)(\w+)/)
  return { rps: +r.stdout.match(/Requests\/sec:\s+([\d.]+)/)[1], p50: round(pick(50), 3), p99: round(pick(99), 3), mbps: +bytes[1] * { KB: 1 / 1024, MB: 1, GB: 1024 }[bytes[2]] }
}
const port = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })

// --- the library --------------------------------------------------------------------------------
const lib = join(dir, 'films'); mkdirSync(lib)
const clip = join(dir, 'clip.mp4'); copyFileSync(`${MEDIA}/movies/A Green Sea (2005)/A Green Sea (2005).mp4`, clip)
const word = i => ['Amber', 'Basalt', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Jasper'][i % 10]
for (let i = 0; i < FILMS; i++) { const n = `${word(i)} ${word(Math.floor(i / 10))} ${i} (${1950 + i % 75})`; mkdirSync(join(lib, n)); linkSync(clip, join(lib, n, `${n}.mp4`)) }
const big = join(lib, 'Big One (2020)'); mkdirSync(big); const bigFile = join(big, 'Big One (2020).mp4')
copyFileSync(clip, bigFile); if (want('files')) execFileSync('sh', ['-c', 'head -c 536870912 /dev/zero >> "$1"', 'sh', bigFile])
execFileSync('gcc', ['-O2', '-o', join(dir, 'floor'), join(here, 'floor.c')])

const server = await Server.fresh(), pid = () => server.proc.pid
try {
  // Size of what has to be installed.
  const bin = server.command()[0], install = target === 'jellyfin' ? dirname(bin) : dirname(bin)
  note('install_mb', round(+execFileSync('du', ['-sk', install]).toString().split('\t')[0] / 1024, 1))

  await finishSetup(server.url); const api = await new Api(server.url).as('bench')
  await addLibrary(api, 'Films', 'movies', lib)
  const count = async () => (await api.items('recursive=true&includeItemTypes=Movie&limit=0')).TotalRecordCount
  const probed = async () => (await api.items('recursive=true&includeItemTypes=Movie&sortBy=Runtime&limit=1')).Items[0]?.RunTimeTicks > 0
  const idle = async () => { let a; do { a = cpu(pid()); await sleep(1500) } while (cpu(pid()) - a > 0.03) }

  let t = performance.now(); await api.post('/Library/Refresh')
  await until('the scan', async () => (await count()) === FILMS + 1 && await probed(), 1800000); await idle(); const cold = round((performance.now() - t) / 1000 - 1.5)
  t = performance.now(); execFileSync(join(dir, 'floor'), ['scan', lib]); if (want('scan')) note('scan_s', cold, round((performance.now() - t) / 1000, 3))
  if (want('scan')) {
  const before = cpu(pid()); await api.post('/Library/Refresh'); await sleep(500); await idle(); note('rescan_cpu_s', round(cpu(pid()) - before)) }

  if (want('idle')) {
  await server.restart(); note('memory_idle_mb', await (async () => { /* It scans when it starts, and the helpers leave half a minute later. */ await sleep(target === 'peebee' ? 40000 : 8000); return pss(pid()) })())
  const before = cpu(pid()), w = wakeups(pid()); await sleep(20000)
  note('idle_cpu_ms_per_min', round((cpu(pid()) - before) * 3000), 0); note('idle_wakeups_per_s', round(woken(w, wakeups(pid())) / 20, 1), 0) }
  if (want('start')) {
  const starts = []; for (let i = 0; i < 3; i++) {
    await server.stop(); const [b, a, env] = server.command(), s = performance.now(); let gone
    server.proc = spawn(b, a, { env: { ...process.env, ...env }, stdio: 'ignore' }); server.exited = new Promise(r => server.proc.on('exit', r)); server.proc.on('exit', () => { gone = true })
    for (;;) { if (gone) throw Error('the server exited'); const r = await fetch(`${server.url}/Users/Me?ApiKey=${api.token}`).catch(() => null); if (r?.status === 200) break; await sleep(1) }
    starts.push(performance.now() - s)
  }
  note('start_ms', round(starts.sort((a, b) => a - b)[1], 1)) }

  // Answers. The floor sends as many bytes, already made, over the same connections.
  if (want('answers')) {
  pin(pid(), 0)
  const film = (await api.items(`recursive=true&includeItemTypes=Movie&sortBy=SortName&startIndex=${FILMS >> 1}&limit=1`)).Items[0]
  const u = `userId=${api.userId}&ApiKey=${api.token}`
  for (const [name, path] of [['item', `/Items/${film.Id}?${u}`], ['list100', `/Items?${u}&recursive=true&includeItemTypes=Movie&sortBy=SortName&startIndex=${FILMS >> 2}&limit=100`],
    ['search', `/Items?${u}&recursive=true&includeItemTypes=Movie&searchTerm=cobalt%20d&limit=24`], ['latest', `/Items/Latest?${u}&limit=16`]]) {
    const { length } = Buffer.from(await (await fetch(server.url + path)).arrayBuffer()), p = await port()
    const f = spawn('taskset', ['-c', '0', join(dir, 'floor'), String(p), bigFile, String(length)]); await sleep(200)
    const least = load(`http://127.0.0.1:${p}/${length}`); f.kill()
    load(server.url + path, { secs: SECS * 2 }); const r = load(server.url + path, { secs: SECS * 2 }), alone = load(server.url + path, { conns: 1 })
    note(`${name}_rps`, round(r.rps, 0), round(least.rps, 0)); note(`${name}_p99_ms`, r.p99, least.p99); note(`${name}_alone_p50_ms`, alone.p50)
  }
  note('memory_loaded_mb', pss(pid())) }

  // Files: 1 MB pieces to 50 viewers, and one whole 512 MB download.
  if (want('files')) {
  pin(pid(), 0); const one = (await api.movie('Big One')).Id
  const stream = `/Videos/${one}/stream.mp4?static=true&ApiKey=${api.token}`, p = await port()
  const f = spawn('taskset', ['-c', '0', join(dir, 'floor'), String(p), bigFile, '1']); await sleep(200)
  const files = async (url, id) => {
    const range = ['Range: bytes=104857600-105906175']; load(url, { conns: 50, headers: range, secs: 2 })
    const a = cpu(id), s = performance.now(), r = load(url, { conns: 50, headers: range }), used = cpu(id) - a
    const c = cpu(id), g = performance.now(); execFileSync('taskset', ['-c', '1', 'curl', '-s', '-o', '/dev/null', url]); const secs = (performance.now() - g) / 1000
    return { mbps: round(r.mbps, 0), cpu: round(used / (r.mbps * (performance.now() - s) / 1000 / 1024) , 3), whole: round(statSync(bigFile).size / 1048576 / secs, 0), wholeCpu: round((cpu(id) - c) / (statSync(bigFile).size / 2 ** 30), 3) }
  }
  const least = await files(`http://127.0.0.1:${p}/file`, f.pid), mine = await files(server.url + stream, pid()); f.kill()
  note('stream50_mb_s', mine.mbps, least.mbps); note('download_mb_s', mine.whole, least.whole); note('download_cpu_s_per_gb', mine.wholeCpu, least.wholeCpu)
  note('memory_streaming_mb', pss(pid())); }
  pin(pid(), `0-${cpus().length - 1}`)

  // From asking to the first bytes: HEVC that must be encoded, and a seek in H.264 that needn't be.
  // The floor is ffmpeg alone, doing the same work.
  if (want('hls')) {
    await addLibrary(api, 'Real', 'movies', `${MEDIA}/movies`); await api.post('/Library/Refresh')
    const [deep, long] = await until('the real films', async () => { const m = [await api.movie('Deep Trench'), await api.movie('Long Drift')]; return m.every(x => x.RunTimeTicks > 0) && m }, 600000); await idle()
    const HLS = { Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }
    const get = async u => { const r = await api.get(u.pathname + u.search); if (r.status !== 200 || !r.buf.length) throw Error(`${u.pathname}: ${r.status}`); return r }
    const inside = (r, base) => r.text.split('\n').filter(l => l && !l.startsWith('#')).map(l => new URL(l.trim(), base))
    const middle = async (n, f) => { const x = []; for (let i = 0; i < n; i++) { const s = performance.now(); await f(() => x.push(performance.now() - s)) } return round(x.sort((a, b) => a - b)[n >> 1], 0) }
    const first = (id, second) => middle(5, async done => {
      const info = (await api.post(`/Items/${id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile: { DirectPlayProfiles: [], TranscodingProfiles: [HLS] } })).json
      const master = new URL(server.url + info.MediaSources[0].TranscodingUrl), main = inside(await get(master), master)[0], list = await get(main)
      let n = 0, at = 0; for (const [, len] of list.text.matchAll(/#EXTINF:([\d.]+)/g)) { if (at + +len > second) break; at += +len; n++ }
      await get(inside(list, main)[n]); done()
      await api.call('DELETE', `/Videos/ActiveEncodings?deviceId=bench&playSessionId=${info.PlaySessionId}`); await sleep(300)
    })
    const bare = (name, second, video) => middle(5, async done => { execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-ss', `${second}`, '-i', `${MEDIA}/movies/${name}`, '-t', '3', '-map', '0:v:0', '-map', '0:a:0', ...video, '-c:a', 'aac', '-f', 'mpegts', join(dir, 'seg.ts')]); done() })
    note('hls_encode_first_ms', await first(deep.Id, 0), await bare('Deep Trench (2023)/Deep Trench (2023).mkv', 0, ['-c:v', 'libx264', '-preset', 'veryfast']))
    note('hls_copy_seek_ms', await first(long.Id, 300), await bare('Long Drift (2010)/Long Drift (2010).mp4', 300, ['-c:v', 'copy']))
  }
} finally { await server.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }) }

// Build each revision once and use installed executables in place. Both use
// this checkout's driver. Each child gets an empty results file of its own.
async function compare(noise, args) {
  const [a, b, stages] = noise ? [args[0], args[0], args[1]] : args
  if (!a || !b || args.length > (noise ? 2 : 3) || stages?.split(',').some(s => !STAGES.includes(s))) {
    console.error('usage: node perf/bench.mjs ab REF_OR_BINARY REF_OR_BINARY [STAGE,...] | noise REF_OR_BINARY [STAGE,...]')
    process.exit(2)
  }
  const root = dirname(here), dir = mkdtempSync(join(tmpdir(), 'peebee-ab-'))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  const resolve = name => {
    if (!isAbsolute(name)) return { sha: git('rev-parse', '--verify', '--end-of-options', `${name}^{commit}`) }
    const path = realpathSync(name)
    if (!statSync(path).isFile()) throw Error(`expected an executable file: ${name}`)
    accessSync(path, constants.X_OK)
    return { path }
  }
  const build = sha => {
    const cwd = join(dir, sha), archive = join(dir, 'source.tar')
    mkdirSync(cwd)
    git('archive', '-o', archive, sha)
    execFileSync('tar', ['-xf', archive], { cwd })
    execFileSync('./build.sh', { cwd, stdio: 'inherit' })
    return join(cwd, 'build/peebee')
  }
  try {
    const left = resolve(a), right = noise ? left : resolve(b)
    const label = (name, input) => input.sha ? `${name} (${input.sha.slice(0, 12)})` : input.path
    console.log(`A = ${label(a, left)}, B = ${label(b, right)}`)
    const A = left.path ?? build(left.sha)
    const B = right.path ?? (left.sha === right.sha ? A : build(right.sha))
    const runs = { A: [], B: [] }
    for (const side of 'ABBAABBA') {
      // Look just before each run, while neither the server nor wrk is running.
      const before = cpus()
      await new Promise(done => setTimeout(done, 500))
      const busy = cpus().flatMap(({ times }, i) => {
        const old = before[i]?.times
        if (!old) return []
        const total = Object.keys(times).reduce((sum, k) => sum + times[k] - old[k], 0)
        return total && times.idle - old.idle < 0.9 * total ? [i] : []
      })
      const name = side + (runs[side].length + 1)
      if (busy.length) console.warn(`${name}: other work on CPU ${busy.join(', ')} before the run`)
      console.error(`Measuring ${name}`)
      const file = join(dir, name + '.json')
      execFileSync(process.execPath, [process.argv[1], 'peebee', ...(stages ? [stages] : [])], {
        env: { ...process.env, PEEBEE: side === 'A' ? A : B, BENCH_OUTPUT: file, TMPDIR: dir },
        stdio: ['ignore', 'ignore', 'inherit']
      })
      runs[side].push(JSON.parse(readFileSync(file, 'utf8')).results)
    }
    report(runs, noise)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function report({ A, B }, noise) {
  const mean = xs => xs.reduce((s, x) => s + x, 0) / xs.length
  const range = xs => Math.max(...xs) - Math.min(...xs)
  const fmt = x => String(+x.toFixed(4))
  console.log('4 pairs, AB BA AB BA. Noise is the largest spread within one build.')
  console.log('measure'.padEnd(30), ...['mean A', 'mean B', 'B - A', 'noise'].map(s => s.padStart(11)), ' approximate 95% interval for B - A')
  for (const key of Object.keys(A[0])) {
    const a = A.map(r => r[key]), b = B.map(r => r[key])
    if (![...a, ...b].every(Number.isFinite)) throw Error(`missing measurement: ${key}`)
    const changes = b.map((v, i) => v - a[i]), delta = mean(changes)
    // Paired t interval, four differences and three degrees of freedom.
    const margin = 3.182 * Math.sqrt(changes.reduce((s, x) => s + (x - delta) ** 2, 0) / (4 * 3))
    const spread = noise ? range([...a, ...b]) : Math.max(range(a), range(b))
    const verdict = noise ? '' : Math.abs(delta) <= Math.max(spread, margin) ? "can't tell" : delta > 0 ? 'higher' : 'lower'
    console.log(key.padEnd(30), ...[mean(a), mean(b), delta, spread].map(x => fmt(x).padStart(11)),
      ` [${fmt(delta - margin)}, ${fmt(delta + margin)}] ${verdict}`)
  }
}
