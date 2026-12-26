// Which of Jellyfin's calls Peebee answers, by area: node e2e/apps/coverage.mjs [AREA|--missing]
// Asks for each call in Jellyfin's own description, with real IDs, and counts those that aren't "no such
// address". An answer isn't proof that it is right: SPEC.md and its tests say that.
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { description } from './description.mjs'
// One of the calls deletes a film for good, so it gets films of its own.
const films = mkdtempSync(join(tmpdir(), 'coverage-'))
process.on('exit', () => rmSync(films, { recursive: true, force: true }))
cpSync(process.env.MEDIA ?? '/tmp/peebee-media', films, { recursive: true }); process.env.MEDIA = films
const { readyServer } = await import('../lib.mjs')
const spec = description(), only = process.argv[2], every = only === '--missing'
const { server, admin: api } = await readyServer(), film = (await api.movie('Red Tide')).Id, show = (await api.items('recursive=true&includeItemTypes=Series')).Items[0].Id
const areas = new Map(), 
  // These would end the run. Peebee has the ones that say true.
  skip = new Map(Object.entries({ '/Startup': true, '/Sessions/Logout': true, '/Users/{userId}': true, '/Users/Password': true, '/System/Restart': false, '/System/Shutdown': false })), end = { delete: 9, post: 1, get: 0 }
const ops = Object.entries(spec.paths).flatMap(([path, all]) => Object.entries(all).filter(([m]) => ['get', 'post', 'delete'].includes(m)).map(([m, o]) => ({ m, path, area: o.tags?.[0] ?? '?' }))).sort((a, b) => end[a.m] - end[b.m])
for (const { m, path, area } of ops) {
  const a = areas.get(area) ?? { all: 0, missing: [] }; areas.set(area, a); a.all++
  const at = path.replace('{userId}', api.userId).replace('{seriesId}', show).replace(/\{(itemId|videoId|routeItemId|mediaSourceId|routeMediaSourceId)\}/g, film).replace(/\{(imageType|routeFormat|format)\}/g, x => x.includes('mage') ? 'Primary' : 'vtt').replace(/\{container\}/g, 'mp4').replace(/\{[^}]*[Ii]ndex\}|\{routeStartPositionTicks\}/g, '0').replace(/\{[^}]+\}/g, 'x')
  // A stranger is told 401 for everything, so a real address is told from none by asking signed in, without a body.
  const known404 = [...skip].find(([p]) => p === '/Startup' ? path.startsWith(p) : path === p && m !== 'get')
  const r = known404 ? { status: known404[1] ? 200 : 404 } : await api.call(m.toUpperCase(), at, m === 'post' ? {} : undefined).catch(() => ({ status: 0 }))
  if (r.status === 401 && (await api.get('/Users/Me')).status !== 200) throw Error(`signed out by the time of ${m} ${path}`)
  if (r.status === 404 && !(await known(m, at))) a.missing.push(`${m.toUpperCase()} ${path}`)
}
/// Some real addresses answer 404 because the thing asked for isn't there. OPTIONS can't tell, so those are listed here.
async function known(m, at) { return /Images\/Primary|\/Subtitles\/|\/SyncPlay\//.test(at) && m === 'get' }
let all = 0, have = 0
for (const [name, a] of [...areas].sort()) { all += a.all; have += a.all - a.missing.length; if (only && !every && only !== name) continue; console.log(`${name.padEnd(22)} ${`${a.all - a.missing.length}`.padStart(3)} of ${a.all}`); if (only) console.log(a.missing.map(x => `  ${x}`).join('\n')) }
console.log(`${'all'.padEnd(22)} ${`${have}`.padStart(3)} of ${all}`)
await server.close()
