import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Server, TARGET } from './server.mjs'
export { TARGET }

export const MEDIA = process.env.MEDIA ?? '/tmp/peebee-media'
execFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures.sh'), [MEDIA], { stdio: 'inherit' })
export const USER = 'fin', PASS = 'fin-e2e-Pass'
export const NOWHERE = `${'0'.repeat(31)}1`

export const sleep = ms => new Promise(r => setTimeout(r, ms))
// Peebee answers at once, so waiting longer only slows the tests. Looking at a client takes a while, though.
const PAUSE = TARGET === 'peebee' && !process.env.CLIENT ? 20 : 200
export async function until(what, fn, ms = 60000) {
  const end = Date.now() + ms
  let last
  for (;;) {
    try { const v = await fn(); if (v) return v } catch (e) { last = e }
    if (Date.now() > end) throw Error(`timed out after ${ms} ms waiting for ${what}${last ? `: ${last.message}` : ''}`)
    await sleep(PAUSE)
  }
}
export const plain = n => n.replace(/ \(\d{4}\)$/, '')
export const names = r => r.Items.map(i => plain(i.Name))
export const probe = file => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]))
/// What this target should answer where Peebee differs from Jellyfin on purpose (SPEC.md, DIFF).
export const differs = ({ jellyfin, peebee }) => ({ jellyfin, peebee })[TARGET]
export const deviceHeader = (id, token) => `MediaBrowser Client="e2e", Device="node", DeviceId="${id}", Version="1.0.0"${token ? `, Token="${token}"` : ''}`

/// One device talking to one server, signed in or not.
export class Api {
  constructor(url, device, token, userId) { Object.assign(this, { url, device, token, userId }) }
  async call(method, path, body, { headers = {}, anonymous = false, raw = false } = {}) {
    const h = { ...(anonymous ? {} : { Authorization: deviceHeader(this.device, this.token) }), ...headers }
    if (body !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json'
    const res = await fetch(this.url + path, { method, headers: h, redirect: 'manual', body: body === undefined ? undefined : raw ? body : JSON.stringify(body) })
    const buf = Buffer.from(await res.arrayBuffer()), type = res.headers.get('content-type') ?? ''
    return { status: res.status, headers: res.headers, type, buf, text: buf.toString(), json: type.includes('json') && buf.length ? JSON.parse(buf.toString()) : undefined }
  }
  get(path, o) { return this.call('GET', path, undefined, o) }
  post(path, body, o) { return this.call('POST', path, body, o) }
  del(path) { return this.call('DELETE', path) }
  signIn(name = USER, pass = PASS) { return this.post('/Users/AuthenticateByName', { Username: name, Pw: pass }) }
  /// A new device, signed in.
  async as(device, name = USER, pass = PASS) {
    const r = await new Api(this.url, device).signIn(name, pass)
    if (r.status !== 200) throw Error(`signing in as ${name}: ${r.status}`)
    return new Api(this.url, device, r.json.AccessToken, r.json.User.Id)
  }
  anon(device = 'nobody') { return new Api(this.url, device) }
  async items(query) {
    const r = await this.get(`/Items?userId=${this.userId}&${query}`)
    if (r.status !== 200) throw Error(`listing items (${query}): ${r.status}`)
    return r.json
  }
  movies(query = '') { return this.items(`recursive=true&includeItemTypes=Movie&sortBy=SortName&${query}`) }
  async movie(name) {
    const found = (await this.movies()).Items.find(i => plain(i.Name) === name)
    if (!found) throw Error(`no film called ${name}`)
    return found
  }
  async item(id) { return (await this.get(`/Items/${id}?userId=${this.userId}`)).json }
  async state(id) { return (await this.item(id)).UserData }
  async show() { return (await this.items('recursive=true&includeItemTypes=Series')).Items[0] }
  async episodes(query = '') { return (await this.get(`/Shows/${(await this.show()).Id}/Episodes?userId=${this.userId}&${query}`)).json.Items }
  watched(id, on = true) { return this.call(on ? 'POST' : 'DELETE', `/UserPlayedItems/${id}?userId=${this.userId}`) }
  favourite(id, on = true) { return this.call(on ? 'POST' : 'DELETE', `/UserFavoriteItems/${id}?userId=${this.userId}`) }
  report(kind, id, seconds, session = 'e2e') {
    return this.post(`/Sessions/Playing${kind}`, { ItemId: id, MediaSourceId: id, PositionTicks: Math.round(seconds * 1e7), PlaySessionId: session, CanSeek: true, PlayMethod: 'DirectPlay' })
  }
  /// Plays from the start and stops at `seconds`.
  async watchTo(id, seconds) {
    for (const [kind, at] of [['', 0], ['/Stopped', seconds]]) {
      const r = await this.report(kind, id, at)
      if (r.status !== 204) throw Error(`reporting playback: ${r.status}`)
    }
    // Jellyfin answers before it has saved.
    if (TARGET === 'jellyfin') await sleep(300)
    return this.state(id)
  }
}

const TYPES = ['Movie', 'Series', 'Season', 'Episode']
export const addLibrary = (api, name, kind, path, watched = false) => api.post(`/Library/VirtualFolders?name=${encodeURIComponent(name)}&collectionType=${kind}&refreshLibrary=false`,
  // Online metadata is off, so names come only from the files.
  { LibraryOptions: { EnableRealtimeMonitor: watched, PathInfos: [{ Path: path }], TypeOptions: TYPES.map(Type => ({ Type, MetadataFetchers: [], ImageFetchers: [] })) } })

export async function scan(api, what, done) {
  const r = await api.post('/Library/Refresh')
  if (r.status !== 204) throw Error(`starting a scan: ${r.status}`)
  await until(what, done)
}
/// Name and finish the first user on a new server.
export async function finishSetup(url) {
  const api = new Api(url, 'setup')
  await until('the setup wizard', async () => (await api.get('/Startup/User')).status === 200)
  const made = await api.post('/Startup/User', { Name: USER, Password: PASS })
  if (made.status !== 204) throw Error(`naming the first user: ${made.status} ${made.text}`)
  const done = await api.post('/Startup/Complete')
  if (done.status !== 204) throw Error(`finishing setup: ${done.status}`)
  // The same tests, while our own apps speak our own protocol.
  if (process.env.TALK && (await (await new Api(url).as('talk')).post('/Peebee/Protocol', { On: true })).status !== 204) throw Error('no protocol of our own')
}
export async function fillLibraries(api) {
  for (const [name, kind, dir] of [['Movies', 'movies', 'movies'], ['Shows', 'tvshows', 'shows']]) {
    const r = await addLibrary(api, name, kind, `${MEDIA}/${dir}`)
    if (r.status !== 204) throw Error(`adding ${name}: ${r.status} ${r.text}`)
  }
  await scan(api, 'the first scan', async () => {
    const all = (await api.items('recursive=true&includeItemTypes=Movie,Episode')).Items
    return all.length === 8 && all.every(i => i.RunTimeTicks > 0)
  })
}
/// A server that has been set up and scanned, and its administrator.
export async function readyServer() {
  const server = await Server.fresh()
  await finishSetup(server.url)
  const admin = await new Api(server.url).as('e2e-admin')
  await fillLibraries(admin)
  return { server, admin }
}
/// Does `f` while our own protocol is on, which only an administrator can turn on.
export const talking = async (admin, f) => {
  const set = async On => { const r = await admin.post('/Peebee/Protocol', { On }); if (r.status !== 204) throw Error(`the switch said ${r.status}`) }
  await set(true); try { return await f() } finally { await set(false) }
}
