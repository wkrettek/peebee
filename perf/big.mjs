// Measures our server on a small library and on a very large one, to find what grows faster than it should:
//   node perf/big.mjs [FILMS SHOWS]...      each pair is one library, "2000 200 50000 5000" if none is given
// Every show has 10 episodes in 2 seasons. A row ends with how many times longer the last library took than
// the first. Only for comparing two builds on one machine (PEEBEE=path picks the build): nothing is saved.
import { execFileSync } from 'node:child_process'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.TARGET = 'peebee'
const { Api, MEDIA, addLibrary, finishSetup, sleep, until } = await import('../e2e/lib.mjs')
const { Server } = await import('../e2e/server.mjs')
const given = process.argv.slice(2).map(Number)
if (given.length % 2 || given.some(n => !Number.isInteger(n) || n < 1)) { console.error('usage: node perf/big.mjs [FILMS SHOWS]...'); process.exit(2) }
const sizes = []; for (const all = given.length ? given : [2000, 200, 50000, 5000]; all.length;) sizes.push(all.splice(0, 2))

const tick = +execFileSync('getconf', ['CLK_TCK'])
const cpu = pid => { const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return (+f[11] + +f[12]) / tick }
const pss = pid => +(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').match(/^Pss:\s+(\d+)/m)[1]) / 1024
const WORDS = ['Amber', 'Basalt', 'Cobalt', 'Delta', 'Ember', 'Fjord', 'Garnet', 'Harbor', 'Indigo', 'Jasper']
const word = i => WORDS[i % 10], name = i => `${word(i)} ${word(Math.floor(i / 10))} ${i} (${1950 + i % 75})`
const middle = x => x.sort((a, b) => a - b)[x.length >> 1]

function build(dir, films, shows) {
  // A file can have about 65,000 names on ext4, so no copy gets more than 20,000.
  let used = 0, copy = 0
  const clip = () => { const c = join(dir, `clip${copy}.mp4`); if (used++ % 20000 === 0) { copy++; const next = join(dir, `clip${copy}.mp4`); copyFileSync(`${MEDIA}/movies/A Green Sea (2005)/A Green Sea (2005).mp4`, next); return next } return c }
  for (let i = 0; i < films; i++) { const d = join(dir, 'films', name(i)); mkdirSync(d, { recursive: true }); linkSync(clip(), join(d, `${name(i)}.mp4`)) }
  for (let i = 0; i < shows; i++) for (const s of [1, 2]) {
    const d = join(dir, 'shows', `Show ${name(i)}`, `Season ${s}`); mkdirSync(d, { recursive: true })
    for (let e = 1; e <= 5; e++) linkSync(clip(), join(d, `Show ${i} S0${s}E0${e}.mp4`))
  }
}

async function measure(films, shows) {
  const out = new Map(), dir = mkdtempSync(join(tmpdir(), 'big-')), total = films + shows * 10
  build(dir, films, shows)
  const server = await Server.fresh(), pid = () => server.proc.pid
  const quiet = async () => { let a; do { a = cpu(pid()); await sleep(1500) } while (cpu(pid()) - a > 0.03) }
  try {
    await finishSetup(server.url); const api = await new Api(server.url).as('big')
    for (const [n, kind, at] of [['Films', 'movies', 'films'], ['Shows', 'tvshows', 'shows']]) await addLibrary(api, n, kind, join(dir, at), true)
    const count = async () => (await api.items('recursive=true&includeItemTypes=Movie,Episode&limit=0')).TotalRecordCount
    const ask = async path => { const s = performance.now(), r = await api.get(path); if (r.status !== 200) throw Error(`${path}: ${r.status}`); return performance.now() - s }
    // The longest that somebody else waits for a small answer while `work` is done.
    const stall = async (path, work, done) => {
      let over = false, worst = 0
      const other = (async () => { while (!over) { worst = Math.max(worst, await ask(path)); await sleep(1) } })()
      await work(); await done(); over = true; await other
      return worst
    }
    const small = '/Users/Me', idle = async () => (await api.get('/Library/VirtualFolders')).json.every(l => l.RefreshStatus === 'Idle')

    let t = performance.now()
    const first = await stall(small, () => api.post('/Library/Refresh'), () => until('the scan', async () => await count() === total, 1800000))
    out.set('first scan, s', (performance.now() - t) / 1000); out.set('first scan, longest wait, ms', first)
    await quiet(); let c
    out.set('rescan, longest wait, ms', await stall(small, () => api.post('/Library/Refresh'), async () => { await sleep(500); await until('the rescan', idle, 600000); await count() }))
    await quiet(); c = cpu(pid()); await api.post('/Library/Refresh'); await sleep(500); await quiet(); out.set('rescan CPU, s', cpu(pid()) - c)
    out.set('memory after scanning, MB', pss(pid()))

    // One film comes, as it does when a download ends: moved in whole, so that it counts at once.
    const waits = [], cpus = []
    for (let i = 0; i < 5; i++) {
      const away = join(dir, `new${i}`), n = `New ${i} (2020)`; mkdirSync(away); copyFileSync(join(dir, 'clip1.mp4'), join(away, `${n}.mp4`))
      const before = cpu(pid())
      waits.push(await stall(small, async () => renameSync(away, join(dir, 'films', n)), () => until('the new film', async () => await count() === total + i + 1, 120000)))
      await quiet(); cpus.push(cpu(pid()) - before)
    }
    out.set('one new film, longest wait, ms', middle(waits)); out.set('one new film, CPU, s', middle(cpus))

    const u = `userId=${api.userId}`, film = (await api.movies(`startIndex=${films >> 1}&limit=1`)).Items[0].Id
    const show = (await api.items(`recursive=true&includeItemTypes=Series&startIndex=${shows >> 1}&limit=1`)).Items[0].Id
    const library = (await api.get(`/UserViews?${u}`)).json.Items.find(l => l.Name === 'Shows').Id, all = 'recursive=true&includeItemTypes=Movie'
    const second = (await api.get(`/Shows/${show}/Episodes?${u}`)).json.Items[1].Id
    // Somebody who has watched a good part of it.
    const seen = (await api.movies(`limit=${Math.min(films >> 2, 5000)}&fields=`)).Items; for (const i of seen.filter((_, n) => n % 5 === 0)) await api.watched(i.Id)
    for (let i = 0; i < shows; i += Math.ceil(shows / 200)) await api.watched((await api.get(`/Items?${u}&recursive=true&includeItemTypes=Episode&startIndex=${i * 10}&limit=1`)).json.Items[0].Id)
    for (const [what, path] of [
      ['a film', `/Items/${film}?${u}`],
      ['100 films by name', `/Items?${u}&${all}&sortBy=SortName&startIndex=${films >> 2}&limit=100`],
      ['100 films by date', `/Items?${u}&${all}&sortBy=DateCreated&sortOrder=Descending&limit=100`],
      ['100 films by year, name', `/Items?${u}&${all}&sortBy=ProductionYear,SortName&sortOrder=Descending&limit=100`],
      ['20 films by chance', `/Items?${u}&${all}&sortBy=Random&limit=20`],
      ['20 films last played', `/Items?${u}&${all}&sortBy=DatePlayed&sortOrder=Descending&limit=20`],
      ['100 unwatched films', `/Items?${u}&${all}&sortBy=SortName&isPlayed=false&limit=100`],
      ['films of 1999', `/Items?${u}&${all}&years=1999&limit=100`],
      ['search, films', `/Items?${u}&${all}&searchTerm=cobalt%20d&limit=24`],
      ['search, everything', `/Items?${u}&recursive=true&searchTerm=amber&limit=24`],
      ['shows of a library', `/Items?${u}&parentId=${library}&sortBy=SortName&limit=100`],
      ['latest', `/Items/Latest?${u}&limit=16`],
      ['latest seasons', `/Items/Latest?${u}&includeItemTypes=Season&limit=16`],
      ['seasons of a show', `/Shows/${show}/Seasons?${u}`],
      ['episodes of a show', `/Shows/${show}/Episodes?${u}`],
      ['next up', `/Shows/NextUp?${u}&limit=24`],
      ['next up of a show', `/Shows/NextUp?${u}&seriesId=${show}`],
      ['resume', `/UserItems/Resume?${u}&limit=12`],
      ['counts', `/Items/Counts?${u}`],
      ['filters', `/Items/Filters?${u}&includeItemTypes=Movie`],
      ['how to play', `/Items/${second}/PlaybackInfo?${u}`],
    ]) { for (let i = 0; i < 5; i++) await ask(path); const x = []; for (let i = 0; i < 40; i++) x.push(await ask(path)); out.set(`${what}, ms`, middle(x)) }

    await server.stop(); const [bin, args, env] = server.command(), { spawn } = await import('node:child_process'); t = performance.now()
    server.proc = spawn(bin, args, { env: { ...process.env, ...env }, stdio: 'ignore' }); server.exited = new Promise(r => server.proc.on('exit', r))
    for (;;) { if ((await api.get(small).catch(() => null))?.status === 200) break; await sleep(1) }
    out.set('start, ms', performance.now() - t)
    // It scans when it starts, and the helpers leave half a minute later.
    await sleep(40000); out.set('idle memory, MB', pss(pid()))
  } finally { await server.close().catch(() => {}); rmSync(dir, { recursive: true, force: true }) }
  return out
}

const results = []
for (const [films, shows] of sizes) { console.error(`${films} films and ${shows} shows`); results.push(await measure(films, shows)) }
const show = v => v === undefined ? '-' : v.toFixed(v < 100 ? 2 : 0)
console.log(''.padEnd(32) + sizes.map(([f, s]) => `${f}+${s}`.padStart(13)).join('') + 'grows'.padStart(9))
for (const k of results[0].keys()) { const row = results.map(r => r.get(k)); console.log(k.padEnd(32) + row.map(v => show(v).padStart(13)).join('') + `${(row.at(-1) / Math.max(row[0], 0.001)).toFixed(1)}x`.padStart(9)) }
