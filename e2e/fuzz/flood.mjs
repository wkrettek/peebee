// One signed-in person who means harm, with all that our own protocol lets them open, against everybody else (PROTO-7): four
// sockets that ask for the whole library and drop it at once, over and over, and 128 answers that nobody takes. Meanwhile
// somebody else asks a small thing by HTTP. They may wait LIMIT, also after it is over, and the server may take ROOM more memory.
//   e2e/run.sh flood [--films N]
// The same by HTTP is written beside it, to compare. It takes about two minutes.
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.TARGET = 'peebee'
const { Api, MEDIA, PASS, addLibrary, deviceHeader, finishSetup, scan, sleep, until } = await import('../lib.mjs'), { Server } = await import('../server.mjs'), { Talk, ask, drop } = await import('../talk.mjs')
const at = process.argv.indexOf('--films'), films = at < 0 ? 1500 : +process.argv[at + 1], LIMIT = 500, ROOM = 200, LARGE = '/Items?recursive=true&fields=Overview,MediaSources,MediaStreams,Path,People,Genres,Chapters,ProviderIds'
const dir = mkdtempSync(join(tmpdir(), 'flood-')); for (let i = 0; i < films; i++) copyFileSync(`${MEDIA}/movies/Red Tide (2019)/Red Tide (2019).mp4`, join(dir, `Film ${i} (2000).mp4`))
const server = await Server.fresh(); await finishSetup(server.url); const admin = await new Api(server.url).as('others'); await addLibrary(admin, 'Films', 'movies', dir)
await scan(admin, 'the films', async () => (await admin.get('/Items?recursive=true&includeItemTypes=Movie&limit=1')).json.TotalRecordCount >= films, 400000)
await admin.post('/Users/New', { Name: 'harm', Password: PASS }); const harm = await new Api(server.url).as('harm', 'harm'); await admin.post('/Peebee/Protocol', { On: true })
const memory = () => Math.round(+readFileSync(`/proc/${server.proc.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1] / 1024); let faults = 0
/// What somebody else has to wait meanwhile.
const others = async (what, ms, limit = LIMIT) => {
  const all = [], before = memory(); let most = before; for (const end = Date.now() + ms; Date.now() < end;) { const t = performance.now(); await admin.get('/Users/Me'); all.push(performance.now() - t); most = Math.max(most, memory()); await sleep(10) } // sleep: a person asks now and then
  all.sort((a, b) => a - b); const bad = all.at(-1) > limit || limit < Infinity && most - before > ROOM; if (bad) faults++; console.log(`${bad ? '✖' : ' '} ${what}: others wait ${all[all.length >> 1].toFixed(1)} ms, at most ${all.at(-1).toFixed(0)} ms, and ${most - before} MB more`)
}
const four = async () => { const all = []; for (let i = 0; i < 4; i++) all.push(await Talk.open(harm)); return all }
console.log(`flood: ${films} films, one large answer is ${(await harm.get(LARGE)).buf.length} bytes`); await others('nobody', 2000)
{ let go = true; const agent = new http.Agent({ keepAlive: true, maxSockets: 32 }), all = Array.from({ length: 32 }, async () => { while (go) await new Promise(r => http.get(`${server.url}${LARGE}`, { agent, headers: { authorization: deviceHeader('harm', harm.token) } }, a => { a.resume(); a.on('end', r); a.on('error', r) }).on('error', r)) }); await others('by HTTP, 32 large ones at once, over and over', 5000, Infinity); go = false; await Promise.all(all); agent.destroy() }
{ const all = await four(); for (const t of all) for (let i = 0; i < 32; i++) t.say(ask(++t.last, 'GET', LARGE, '', false)); await others('ours, 128 large ones that nobody takes', 6000); for (const t of all) t.close(); await sleep(1500) } // sleep: they end
{
  const all = await four(); let asked = 0, go = true; const flood = Promise.all(all.map(async t => { while (go && !t.why) { const n = ++t.last; t.say(ask(n, 'GET', LARGE)); t.say(drop(n)); if (++asked % 50 === 0) await sleep(1) } })); setTimeout(() => { go = false }, 1000)
  await others('ours, a second of asking and dropping', 4000); await flood; for (const t of all) t.close(); const from = Date.now(); let quick = 0
  await until('', async () => { const t = Date.now(); await admin.get('/Users/Me'); quick = Date.now() - t < 50 ? quick + 1 : 0; return quick >= 20 }, 60000).catch(() => {}); const after = (Date.now() - from) / 1000; if (after > 3) faults++; console.log(`${after > 3 ? '✖' : ' '} after ${asked} of those it is over, and others are held up for ${after.toFixed(1)} s more`)
}
// Much to work out, and little to say. What takes longest here is looked for first.
{
  const tries = ['/Items?recursive=true&searchTerm=zzz', '/Items?recursive=true&sortBy=Random&limit=1', '/Items?recursive=true&sortBy=SortName,DateCreated,PremiereDate&sortOrder=Descending&limit=1&fields=MediaSources', '/Items?recursive=true&limit=0', '/Items/Filters?recursive=true', '/Genres?recursive=true', `/Items?recursive=true&searchTerm=${encodeURIComponent('film 1')}&limit=1`, '/Items/Latest?limit=1', '/Shows/NextUp?limit=1', '/Items?recursive=true&isPlayed=false&sortBy=DatePlayed&limit=1'], cost = []
  for (const q of tries) { const t = performance.now(); let n; for (let i = 0; i < 5; i++) n = (await harm.get(q)).buf.length; cost.push([(performance.now() - t) / 5, q, n]) } cost.sort((a, b) => b[0] - a[0]); const [ms, dear, size] = cost[0]; console.log(`  the dearest small question: ${dear}, ${ms.toFixed(1)} ms for ${size} bytes`)
  { let go = true; const agent = new http.Agent({ keepAlive: true, maxSockets: 128 }), all = Array.from({ length: 128 }, async () => { while (go) await new Promise(r => http.get(`${server.url}${dear}`, { agent, headers: { authorization: deviceHeader('harm', harm.token) } }, a => { a.resume(); a.on('end', r); a.on('error', r) }).on('error', r)) }); await others('by HTTP, 128 of those at once, over and over', 5000, Infinity); go = false; await Promise.all(all); agent.destroy() }
  const all = await four(); let go = true, n = 0; const work = Promise.all(all.map(t => Promise.all(Array.from({ length: 32 }, async () => { while (go && !t.why) { await t.call('GET', dear).catch(() => {}); n++ } })))); await others('ours, 128 of those at once, over and over', 5000, 1000); go = false; await work; console.log(`  ${n} answered, closed: ${all.map(t => t.why).join()}`); for (const t of all) t.close()
}
console.log(`flood: ${faults} faults`); server.proc.kill('SIGKILL'); await sleep(300); for (const d of [dir, server.dir]) rmSync(d, { recursive: true, force: true }) // sleep: it is busy, and wouldn't end by itself
process.exit(faults ? 1 : 0)
