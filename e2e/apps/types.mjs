// Checks answers against Jellyfin's own description of its API, as an app with strict types would:
// every field that can't be null must be there, and each must have the type, format or name it should.
//   TARGET=peebee|jellyfin node e2e/apps/types.mjs
// Real Jellyfin gives the description (/api-docs/openapi.json). It is kept in ~/.peebee, not here.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deviceHeader, readyServer } from '../lib.mjs'

const kept = join(process.env.PEEBEE_TOOLS ?? join(process.env.HOME, '.peebee'), 'jellyfin-api.json')
const { server, admin } = await readyServer()
if (!existsSync(kept)) {
  if (process.env.TARGET !== 'jellyfin') { console.error('Run it once with TARGET=jellyfin, to get the description.'); await server.close(); process.exit(2) }
  const r = await admin.get('/api-docs/openapi.json'); if (r.status !== 200) throw Error(`the description: ${r.status}`)
  writeFileSync(kept, r.text)
}
const doc = JSON.parse(readFileSync(kept, 'utf8')), found = new Map()
const FORMATS = {
  uuid: /^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i, 'date-time': /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/,
  int32: v => Number.isInteger(v) && Math.abs(v) < 2 ** 31, int64: Number.isInteger,
}
function check(value, schema, where, trail) {
  const wrong = what => { const k = `${trail}: ${what}`; if (!found.has(k)) found.set(k, new Set()); found.get(k).add(where) }
  if (schema.$ref) { const name = schema.$ref.split('/').pop(); return check(value, doc.components.schemas[name], where, trail.includes('.') || trail.includes('[') ? trail : name) }
  if (value === null) { if (!schema.nullable) wrong('null'); return }
  if (schema.allOf) return schema.allOf.forEach(s => check(value, s, where, trail))
  if (schema.oneOf || schema.anyOf) return
  if (schema.enum) { if (!schema.enum.includes(value)) wrong(`"${value}" is none of ${schema.enum.slice(0, 6).join(', ')}...`); return }
  const is = Array.isArray(value) ? 'array' : typeof value, want = { integer: 'number' }[schema.type] ?? schema.type
  if (want && is !== want) return wrong(`${is}, not ${schema.type}`)
  if (schema.format) { const f = FORMATS[schema.format]; if (f && !(f.test ? f.test(value) : f(value))) wrong(`${JSON.stringify(value)} is no ${schema.format}`) }
  if (is === 'array') return value.forEach(v => check(v, schema.items ?? {}, where, `${trail}[]`))
  if (is !== 'object') return
  for (const [k, s] of Object.entries(schema.properties ?? {})) {
    if (k in value) { check(value[k], s, where, `${trail}.${k}`); continue }
    // A reference to another object is only marked as optional by being wrapped.
    if (!s.nullable && !s.deprecated) wrong(`no ${k}`)
  }
  if (schema.properties && schema.additionalProperties === false) for (const k of Object.keys(value)) if (!(k in schema.properties)) wrong(`${k} is not in the description`)
  if (typeof schema.additionalProperties === 'object') for (const [k, v] of Object.entries(value)) if (!schema.properties?.[k]) check(v, schema.additionalProperties, where, `${trail}{}`)
}
const paths = Object.entries(doc.paths).map(([p, o]) => ({ o, re: RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`, 'i'), exact: !p.includes('{') })).sort((a, b) => b.exact - a.exact)
let asked = 0
async function ask(method, path, body, headers) {
  const res = await admin.call(method, path, body, headers ? { headers } : {}), at = path.split('?')[0], op = paths.find(p => p.re.test(at) && p.o[method.toLowerCase()])?.o[method.toLowerCase()]
  asked++
  const where = `${method} ${at.replace(/[0-9a-f]{32}/g, 'ID')}`, schema = op?.responses['200']?.content?.['application/json']?.schema
  if (res.status !== 200) found.set(`answered ${res.status}`, (found.get(`answered ${res.status}`) ?? new Set()).add(where))
  else if (!op) found.set('not in the description', (found.get('not in the description') ?? new Set()).add(where))
  else if (schema) check(res.json, schema, where, schema.$ref ? '' : 'the answer')
  return res.json
}

const u = admin.userId, film = (await admin.movie('Deep Trench')).Id, long = (await admin.movie('Long Drift')).Id
const [series] = (await admin.items('recursive=true&includeItemTypes=Series')).Items, [episode] = (await admin.items('recursive=true&includeItemTypes=Episode')).Items
await admin.watchTo(long, 100); await admin.favourite(film, true)
await ask('POST', '/Users/AuthenticateByName', { Username: 'fin', Pw: 'fin-e2e-Pass' }, { Authorization: deviceHeader('typed') })
for (const p of ['/System/Info/Public', '/System/Info', '/System/Endpoint', '/Branding/Configuration', '/Users/Public', '/Users', '/Users/Me', `/Users/${u}`, '/DisplayPreferences/usersettings?client=x', '/Library/VirtualFolders',
  `/UserViews?userId=${u}`, '/Items?recursive=true&fields=MediaSources,MediaStreams,Overview,Path,Chapters,People,Genres,Studios,ProviderIds,Etag,DateCreated,SortName,Trickplay', '/Items/Latest', '/UserItems/Resume?mediaTypes=Video', '/Shows/NextUp', '/Items/Counts', '/Items/Filters', '/Items/Filters2',
  ...[film, long, series.Id, episode.Id].flatMap(i => [`/Items/${i}`, `/Items/${i}/Ancestors`, `/Items/${i}/ThemeMedia`, `/Items/${i}/Similar`, `/Items/${i}/SpecialFeatures`]), `/Items/${film}/Intros`, `/MediaSegments/${film}`,
  `/Shows/${series.Id}/Seasons`, `/Shows/${series.Id}/Episodes`, `/UserItems/${film}/UserData`, '/Sessions?controllableByUserId=' + u, '/SyncPlay/List', '/Genres', '/Studios', '/Persons', '/Artists']) await ask('GET', p)
for (const DeviceProfile of [undefined, { DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls' }], SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }] }]) await ask('POST', `/Items/${film}/PlaybackInfo?userId=${u}`, { DeviceProfile })
await ask('POST', `/UserPlayedItems/${film}`); await ask('DELETE', `/UserPlayedItems/${film}`); await ask('DELETE', `/UserFavoriteItems/${film}`)

console.log(`${asked} answers checked, ${found.size} kinds of fault`)
for (const [what, where] of [...found].sort()) console.log(`${what}   (${[...where].slice(0, 3).join('; ')}${where.size > 3 ? ` and ${where.size - 3} more` : ''})`)
await server.close(); process.exit(0)
