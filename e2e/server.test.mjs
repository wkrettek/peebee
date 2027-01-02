// The server behaviours in SPEC.md. Run with TARGET=jellyfin or TARGET=peebee.
import { test as runTest, before as runBefore, after as runAfter } from 'node:test'
import { suite } from './shard.mjs'
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { bars, bright, lights, sup } from './boxes.mjs'
import { appendFileSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, symlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { createServer as createHttp, request } from 'node:http'
import { connect, createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { hostname, networkInterfaces, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CALLS, verdict } from './access.mjs'
import { Server, freePort, lookFor } from './server.mjs'
import { Api, MEDIA, NOWHERE, PASS, TARGET, USER, addLibrary, deviceHeader, differs, fillLibraries, finishSetup, names, plain, probe, readyServer, scan, sleep, talking, until } from './lib.mjs'
import { layouts, now } from './layouts.mjs'
import { Talk, ask, drop, more } from './talk.mjs'

// A timeout on the suite cancels all the tests still waiting for their turn.
// Give each test and each setup or cleanup hook its own clock.
function describe(name, timeout, register) {
  return suite(name, { concurrency: false }, () => register({
    test(title, options, fn) {
      if (typeof options === 'function') return runTest(title, { timeout }, options)
      return runTest(title, { timeout, ...options }, fn)
    },
    before: (fn, options) => runBefore(fn, { timeout, ...options }),
    after: (fn, options) => runAfter(fn, { timeout, ...options })
  }))
}

let server, api
const tmp = mkdtempSync(join(tmpdir(), 'e2e-'))
runAfter(async () => { rmSync(tmp, { recursive: true, force: true }); await server?.close() })
// Each group asks for the state it needs, so any one can run alone: e2e/run.sh peebee AUTH
const once = f => { let p; return () => (p ??= f()) }
const started = once(async () => { server = await Server.fresh(); api = new Api(server.url) })
const signedIn = once(async () => { await started(); await finishSetup(server.url); api = await api.as('e2e-admin') })
const filled = once(async () => { await signedIn(); await fillLibraries(api) })
const file = name => `${MEDIA}/movies/${name}/${name}.mp4`

describe('setup', 60000, ({ test, before }) => {
  before(started)
  test('SETUP-1 a new server says it is not set up', async () => {
    const r = await api.anon().get('/System/Info/Public', { anonymous: true })
    assert.equal(r.status, 200); assert.equal(r.json.StartupWizardCompleted, false)
  })
  test('DIFF-30 the folders are not for strangers', async () => {
    assert.equal((await api.anon().get('/Environment/Drives', { anonymous: true })).status, differs({ jellyfin: 200, peebee: 401 }))
  })
  test('DIFF-1182 a web page from elsewhere cannot set the server up', async () => {
    const own = await Server.fresh(), stranger = new Api(own.url, 'elsewhere')
    try {
      const as = (method, path, body, Origin, headers = {}) => stranger.call(method, path, body, { anonymous: true, headers: { Origin, ...headers } }).then(r => r.status), them = 'http://elsewhere.test', { hostname, port } = new URL(own.url)
      await until('the setup wizard', async () => (await stranger.get('/Startup/User')).status === 200)
      // A browser sends plain text without asking first whether it may.
      assert.equal(await as('POST', '/Startup/User', { Name: 'mallory', Password: 'mallory-Pass' }, them), differs({ jellyfin: 204, peebee: 403 }))
      for (const from of [them, `http://${hostname}.elsewhere.test`, `${them}/${hostname}`, 'null', '']) assert.equal(await as('GET', '/Startup/User', undefined, from), differs({ jellyfin: 200, peebee: 403 }), from)
      if (TARGET === 'peebee') assert.deepEqual([await as('POST', '/Startup/User', { Name: 'mallory', Password: 'mallory-Pass' }, them, { 'Content-Type': 'text/plain' }), await as('POST', '/Startup/Complete', {}, them)], [403, 403])
      // Our own page may, and behind a proxy that has another port, or HTTPS.
      for (const from of [own.url, `https://${hostname}:${port}`, `https://${hostname}`]) assert.equal(await as('GET', '/Startup/User', undefined, from), 200, from)
    } finally { await own.close() }
  })
  test('SETUP-4 the first user cannot be named again', async () => {
    const own = await Server.fresh(), nobody = new Api(own.url), name = Name => nobody.post('/Startup/User', { Name, Password: 'x' }), named = async () => (await nobody.get('/Startup/User')).json.Name
    try {
      await until('the setup wizard', async () => (await nobody.get('/Startup/User')).status === 200)
      assert.equal((await name('fin')).status, 204); assert.equal(await named(), 'fin')
      assert.equal((await name('mallory')).status, 403); assert.equal(await named(), 'fin')
      assert.equal((await nobody.post('/Startup/Complete')).status, 204)
      assert.deepEqual([(await nobody.signIn('mallory', 'x')).status, (await nobody.signIn('fin', 'x')).status], [401, 200])
    } finally { await own.close() }
  })
  test('SETUP-2 the first user is named without signing in, and is an administrator', async () => {
    await signedIn()
    assert.equal((await api.get('/System/Info/Public')).json.StartupWizardCompleted, true)
    assert.equal((await api.get('/Users/Me')).json.Policy.IsAdministrator, true)
  })
  test('SETUP-3 setup is closed afterwards', async () => {
    await signedIn()
    const nobody = api.anon()
    assert.equal((await nobody.post('/Startup/User', { Name: 'mallory', Password: 'x' })).status, 401)
    assert.equal((await nobody.post('/Startup/Complete')).status, 401)
    assert.equal((await nobody.signIn('mallory', 'x')).status, 401)
    assert.equal((await nobody.signIn(USER, PASS)).status, 200)
  })
})

describe('system', 60000, ({ test, before }) => {
  before(signedIn)
  test('SYS-1 public info has what apps look for', async () => {
    const { json } = await api.anon().get('/System/Info/Public', { anonymous: true })
    assert.match(json.Id, /^[0-9a-f]{32}$/); assert.match(json.Version, /^\d+\.\d+\.\d+$/); assert.equal(json.ProductName, 'Jellyfin Server')
  })
  test('SYS-2 ping is open, full info is not', async () => {
    const ping = await api.anon().get('/System/Ping', { anonymous: true })
    assert.deepEqual([ping.status, ping.json], [200, 'Jellyfin Server'])
    assert.equal((await api.anon().get('/System/Info')).status, 401)
    assert.equal((await api.get('/System/Info')).status, 200)
  })
  test('SYS-4 an unknown path is 404', async () => assert.equal((await api.get('/No/Such/Thing')).status, 404))
  test('SYS-6 other origins may call the API', async () => {
    assert.equal((await api.get('/System/Info/Public', { headers: { Origin: 'http://elsewhere.test' } })).headers.get('access-control-allow-origin'), '*')
    // A browser asks first when a request carries `Authorization`, and signing in must pass too.
    for (const path of ['/Items', '/Users/AuthenticateByName']) {
      const r = await api.call('OPTIONS', path, undefined, { anonymous: true, headers: { Origin: 'http://elsewhere.test', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } })
      assert.equal(r.status, 204, path); assert.equal(r.headers.get('access-control-allow-origin'), '*', path)
      assert.match(r.headers.get('access-control-allow-headers'), /authorization/i, path)
    }
  })
  test('SYS-8 however a body arrives', async () => {
    const body = JSON.stringify({ Username: USER, Pw: PASS }), half = body.length >> 1, chunks = [body.slice(0, half), body.slice(half)].map(p => `${p.length.toString(16)}\r\n${p}\r\n`).join('') + '0\r\n\r\n'
    const send = (size, sent, n) => new Promise((ok, no) => {
      const all = `POST /Users/AuthenticateByName HTTP/1.1\r\nHost: x\r\nConnection: close\r\nAuthorization: ${deviceHeader('sys-8')}\r\nContent-Type: application/json\r\n${size}\r\n\r\n${sent}`; let got = ''
      const s = connect({ port: server.port, host: '127.0.0.1', noDelay: true }, async () => { for (let at = 0; at < all.length; at += n) { s.write(all.slice(at, at + n)); await new Promise(setImmediate) } })
      s.on('data', d => { got += d }); s.on('error', no); s.on('end', () => ok([+got.split(' ')[1], got.includes('AccessToken')]))
    })
    for (const n of [1, 7, 10000]) for (const [size, sent] of [[`Content-Length: ${body.length}`, body], ['Transfer-Encoding: chunked', chunks]]) assert.deepEqual(await send(size, sent, n), [200, true], `${size}, ${n} at a time`)
  })
  test('SYS-749 how full the drives are', async () => {
    const { json } = await api.get('/System/Info/Storage'), { bsize, blocks, bavail } = statfsSync(server.dir), near = (a, b) => assert.ok(Math.abs(a - b) < 1e9, `${a} and ${b}`)
    near(json.ProgramDataFolder.FreeSpace, bavail * bsize); near(json.ProgramDataFolder.UsedSpace, (blocks - bavail) * bsize); assert.equal(json.ProgramDataFolder.StorageType, 'Fixed'); assert.ok(json.ProgramDataFolder.DeviceId.startsWith('/'))
    assert.deepEqual(Object.keys(json).sort(), ['CacheFolder', 'ImageCacheFolder', 'InternalMetadataFolder', 'Libraries', 'LogFolder', 'ProgramDataFolder', 'TranscodingTempFolder', 'WebFolder'])
    const libraries = (await api.get('/Library/VirtualFolders')).json; assert.deepEqual(json.Libraries.map(l => [l.Name, l.Folders.map(f => f.Path)]).sort(), libraries.map(l => [l.Name, l.Locations]).sort())
  })
  test('SYS-744 SYS-745 DIFF-743 DIFF-744 what the dashboard offers to choose from', async () => {
    const all = async p => (await api.get(p)).json, one = (list, code) => list.find(l => l.ThreeLetterISOLanguageName === code || l.ThreeLetterISORegionName === code)
    const languages = await all('/Localization/Cultures'), lands = await all('/Localization/Countries'); assert.ok(languages.length > 480)
    assert.deepEqual(one(languages, 'deu'), { Name: 'German', DisplayName: 'German', TwoLetterISOLanguageName: 'de', ThreeLetterISOLanguageName: 'deu', ThreeLetterISOLanguageNames: ['deu', 'ger'] }); assert.equal(one(languages, 'ace').TwoLetterISOLanguageName, '')
    assert.deepEqual(one(lands, 'FIN'), { Name: 'FI', DisplayName: 'Finland', TwoLetterISORegionName: 'FI', ThreeLetterISORegionName: 'FIN' }); assert.equal(one(lands, 'GHA')?.DisplayName, differs({ jellyfin: undefined, peebee: 'Ghana' }))
    const spoken = await all('/Localization/Options'); assert.equal(spoken.length, differs({ jellyfin: 105, peebee: 1 })); assert.deepEqual(spoken.find(o => o.Value === 'en-US'), { Name: 'English', Value: 'en-US' })
    assert.deepEqual(await all('/web/ConfigurationPages?enableInMainMenu=true'), []); if (TARGET === 'peebee') for (const p of ['/Plugins', '/Packages', '/Repositories']) assert.deepEqual(await all(p), [])
    assert.deepEqual((await all('/System/Configuration/MetadataOptions/Default')).MetadataFetcherOrder, [])
  })
  test('SYS-7 / leads to the web client', async () => {
    const r = await api.get('/')
    assert.equal(r.status, 302); assert.match(r.headers.get('location'), /^\/?(web\/|web$)/)
  })
})

describe('existing apps', 60000, ({ test, before }) => {
  let film
  before(async () => { await filled(); film = (await api.movie('Long Drift')).Id })
  test('APPS-1 what is asked before signing in', async () => {
    const quick = await api.anon().get('/QuickConnect/Enabled', { anonymous: true }), look = await api.anon().get('/Branding/Configuration', { anonymous: true })
    assert.deepEqual([quick.status, typeof quick.json, look.status, look.json.SplashscreenEnabled], [200, 'boolean', 200, false])
  })
  test('APPS-2 settings are kept for each user and app', async () => {
    const at = (client, name = 'usersettings') => `/DisplayPreferences/${name}?client=${client}`, usual = (await api.get(at('one'))).json
    assert.deepEqual([usual.SortBy, usual.SortOrder, usual.ShowBackdrop, usual.Client, typeof usual.CustomPrefs], ['SortName', 'Ascending', true, 'one', 'object'])
    assert.equal((await api.post(at('one'), { ...usual, SortBy: 'DateCreated', CustomPrefs: { homesection0: 'resume' } })).status, 204)
    const mine = async (...x) => { const { SortBy, CustomPrefs } = (await api.get(at(...x))).json; return [SortBy, CustomPrefs.homesection0] }
    assert.deepEqual([await mine('one'), await mine('two'), await mine('one', 'else')], [['DateCreated', 'resume'], ['SortName', undefined], ['SortName', undefined]])
    assert.equal((await api.get('/DisplayPreferences/usersettings')).status, 400); assert.equal((await api.anon().get(at('one'))).status, 401)
    await server.restart(); assert.deepEqual(await mine('one'), ['DateCreated', 'resume'])
  })
  test('APPS-3 the addresses of older apps', async () => {
    const u = `/Users/${api.userId}`, ids = r => (r.json.Items ?? r.json).map(i => i.Id)
    for (const [old, now] of [[`${u}/Items?recursive=true&includeItemTypes=Movie&sortBy=SortName`, `/Items?userId=${api.userId}&recursive=true&includeItemTypes=Movie&sortBy=SortName`], [`${u}/Views`, `/UserViews?userId=${api.userId}`], [`${u}/Items/Latest`, `/Items/Latest?userId=${api.userId}`]]) {
      const a = await api.get(old), b = await api.get(now); assert.equal(a.status, 200, old); assert.ok(ids(a).length, old); assert.deepEqual(ids(a), ids(b), old)
    }
    assert.equal((await api.get(`${u}/Items/${film}`)).json.Id, film)
    assert.equal((await api.post(`${u}/PlayedItems/${film}`)).json.Played, true); assert.equal((await api.state(film)).Played, true); assert.equal((await api.del(`${u}/PlayedItems/${film}`)).json.Played, false)
    assert.equal((await api.post(`${u}/FavoriteItems/${film}`)).json.IsFavorite, true); assert.equal((await api.del(`${u}/FavoriteItems/${film}`)).json.IsFavorite, false)
    await api.watchTo(film, 100); assert.deepEqual(ids(await api.get(`${u}/Items/Resume`)), [film]); await api.watched(film, false)
    assert.equal((await api.anon().get(`${u}/Items`)).status, 401)
  })
  test('APPS-4 a speed test', async () => {
    for (const size of [16, 500000, 10000000]) { const r = await api.get(`/Playback/BitrateTest?size=${size}`); assert.equal(r.status, 200); assert.ok(TARGET === 'jellyfin' ? r.buf.length >= size : r.buf.length === size, `${r.buf.length} for ${size}`) }
    assert.equal((await api.get('/Playback/BitrateTest?size=0')).status, 400); assert.equal((await api.anon().get('/Playback/BitrateTest?size=10')).status, 401)
  })
  test('APPS-1130 a paused player is still there', async () => {
    assert.equal((await api.post('/Sessions/Playing/Ping?playSessionId=paused')).status, 204)
  })
  test('APPS-5 what a film does not have is an empty list', async () => {
    for (const p of [`/Items/${film}/Similar`, `/Items/${film}/Intros`, `/Items/${film}/Collections`, `/MediaSegments/${film}`, '/Artists', '/Persons', '/Studios', '/Genres', '/LiveTv/Programs', '/Shows/Upcoming']) assert.deepEqual((await api.get(p)).json, { Items: [], TotalRecordCount: 0, StartIndex: 0 }, p)
    assert.equal((await api.get('/Studios?startIndex=3')).json.StartIndex, 3)
    for (const p of [`/Items/${film}/SpecialFeatures`, `/Items/${film}/LocalTrailers`, '/SyncPlay/List']) assert.deepEqual((await api.get(p)).json, [], p)
    const theme = (await api.get(`/Items/${film}/ThemeMedia`)).json; for (const k of ['ThemeVideosResult', 'ThemeSongsResult', 'SoundtrackSongsResult']) assert.deepEqual([theme[k].Items, theme[k].TotalRecordCount], [[], 0], k)
  })
  test('APPS-6 what an app can do, and where it is', async () => {
    assert.equal((await api.post('/Sessions/Capabilities/Full', { PlayableMediaTypes: ['Video'], SupportedCommands: [] })).status, 204)
    const { status, json } = await api.get('/System/Endpoint'); assert.deepEqual([status, typeof json.IsLocal, typeof json.IsInNetwork], [200, 'boolean', 'boolean'])
  })
  test('APPS-7 counts, years, and what an item is in', async () => {
    const n = (await api.get('/Items/Counts')).json; assert.deepEqual([n.MovieCount, n.SeriesCount, n.EpisodeCount, n.SongCount], [5, 1, 3, 0])
    const libs = (await api.get('/UserViews')).json.Items, movies = libs.find(l => l.Name === 'Movies').Id
    const f = (await api.get(`/Items/Filters?parentId=${movies}`)).json; assert.deepEqual([f.Years, f.Genres, f.Tags, f.OfficialRatings], [[2005, 2010, 2019, 2021, 2023], [], [], []])
    assert.deepEqual((await api.get(`/Items/Filters2?parentId=${movies}`)).json.Genres, [])
    const above = async id => (await api.get(`/Items/${id}/Ancestors`)).json.map(i => i.Name).filter(x => x !== 'Media Folders')
    const [episode] = (await api.items('recursive=true&includeItemTypes=Episode&sortBy=SortName')).Items
    assert.deepEqual([await above(film), await above(episode.Id), await above(movies)], [['Movies'], ['Season 1', 'Fin Tales', 'Shows'], []])
    assert.equal((await api.get(`/Items/${NOWHERE}/Ancestors`)).status, 404)
  })
  test('APPS-8 fields that strict apps need', async () => {
    const [{ LibraryOptions: o }] = (await api.get('/Library/VirtualFolders')).json
    for (const [k, type] of [['Enabled', 'boolean'], ['EnableRealtimeMonitor', 'boolean'], ['EnableInternetProviders', 'boolean'], ['AutomaticRefreshIntervalDays', 'number'], ['SeasonZeroDisplayName', 'string'], ['AllowEmbeddedSubtitles', 'string'], ['SubtitleFetcherOrder', 'object']]) assert.equal(typeof o[k], type, k)
    assert.equal((await api.get('/System/Info')).json.WebSocketPortNumber, +new URL(server.url).port)
    const s = await api.get(`/UserItems/${film}/UserData`); assert.deepEqual([s.status, s.json.Played, s.json.ItemId], [200, false, film])
  })
})

// These use the real ports, 8096 to 8105, and don't mind if something else on this computer has some of them.
describe('which port', 60000, ({ test, after }) => {
  const held = [], started = [], dirs = [], ALL = Array.from({ length: 10 }, (_, n) => 8096 + n)
  // Something that listens there, and says that it is Jellyfin if it has a name.
  const hold = (port, { name, host = '127.0.0.1', deaf = false, loading = false } = {}) => new Promise(done => { const s = deaf ? createServer() : createHttp((_, r) => { if (loading) { r.statusCode = 503; return r.end('Jellyfin Server is loading. Please try again shortly.') } r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(name ? { ServerName: name, ProductName: 'Jellyfin Server', Id: 'a'.repeat(32) } : { hello: 1 })) }); s.on('connection', c => { c.on('error', () => {}); if (deaf) c.resume() }); s.on('error', () => done(null)); s.listen(port, host, () => { held.push(s); done(s) }) })
  const free = port => new Promise(done => { const s = createServer(); s.on('error', () => done(false)); s.listen(port, '127.0.0.1', () => s.close(() => done(true))) })
  const letGo = s => new Promise(r => { if (!s) return r(); s.close(r); s.closeAllConnections?.() })
  const folder = () => { const d = mkdtempSync(join(tmp, 'port-')); dirs.push(d); return d }
  // Starts a server and waits until it serves or has stopped: [port or null, what it said].
  const start = async (dir, ...args) => {
    const p = spawn(process.env.PEEBEE ?? join(dirname(dirname(fileURLToPath(import.meta.url))), 'build/peebee'), ['--data', dir, ...args], { stdio: ['ignore', 'ignore', 'pipe'] }), s = { p, said: '', port: null, code: null, over: new Promise(r => p.on('exit', c => { s.code = c; r() })) }; started.push(s)
    p.stderr.on('data', d => { s.said += d; s.port ??= +(/^peebee: http:\/\/localhost:(\d+)$/m.exec(s.said)?.[1] ?? 0) || null }); await until('the server to start or stop', () => s.port || s.code !== null, 10000); return s
  }
  const stop = async s => { s.p.kill('SIGTERM'); await s.over }
  // Makes sure that 8096 is taken, and says which port is the first free one after it.
  const crowd = async (o = { name: 'den' }) => { const s = await hold(8096, o); for (const p of ALL.slice(1)) if (await free(p)) return [s, p]; throw Error('no free port to test with') }
  after(async () => { for (const s of started) if (s.code === null) await stop(s); for (const s of held) await letGo(s) })
  // About our own command, so there is nothing to try with Jellyfin.
  const ours = f => TARGET === 'peebee' ? f : () => {}

  test('DIFF-1540 the usual port is taken', async () => {
    if (TARGET === 'jellyfin') { const s = new Server(); s.dir = folder(); s.port = (await hold(0)).address().port; s.url = `http://127.0.0.1:${s.port}`; await assert.rejects(s.start(), /exited|did not answer/); return }
    const [other, next] = await crowd(), s = await start(folder()); assert.equal(s.port, next); assert.equal((await fetch(`http://127.0.0.1:${next}/System/Info/Public`)).status, 200); await stop(s); await letGo(other)
  })
  test('PORT-1 PORT-2 a port that is picked is said and kept', ours(async () => {
    const [other, next] = await crowd(), dir = folder(); let s = await start(dir); assert.equal(s.port, next)
    if (other) assert.match(s.said, /8096 is taken by Jellyfin/); assert.match(s.said, new RegExp(`http://localhost:${next}`)); await stop(s); await letGo(other)
    // Jellyfin is gone, and apps still know this server by its own port. Two starts in a row must not see each other's ends.
    for (let i = 0; i < 3; i++) { s = await start(dir); await fetch(`http://127.0.0.1:${s.port}/System/Info/Public`); assert.equal(s.port, next); assert.ok(!/taken/.test(s.said), s.said); await stop(s) }
    if (!(await free(8096))) return
    const first = folder(); s = await start(first); assert.equal(s.port, 8096); assert.ok(!/taken/.test(s.said)); await stop(s)
    // 8096 is kept in the same way.
    const late = await hold(8096, { name: 'den' }); s = await start(first); assert.equal(s.port, next); assert.match(s.said, /usual/); await stop(s); await letGo(late); s = await start(first); assert.equal(s.port, 8096); await stop(s)
  }))
  test('PORT-1 whatever is there', ours(async () => {
    // A program that isn't Jellyfin, one that never says a word, and one that has the port only for another address.
    for (const o of [{}, { deaf: true }, { host: '0.0.0.0' }]) { const [other, next] = await crowd(o), at = Date.now(), s = await start(folder()); assert.equal(s.port, next); assert.ok(Date.now() - at < 4000); if (other) assert.match(s.said, /8096 is taken by another program/); await stop(s); await letGo(other) }
    // Jellyfin, while it starts
    { const [other, next] = await crowd({ loading: true }), s = await start(folder()); assert.equal(s.port, next); if (other) assert.match(s.said, /taken by Jellyfin/); await stop(s); await letGo(other) }
    // In a container, or with IPv6 only
    const six = await hold(8096, { name: 'den', host: '::1' }); if (six) { const s = await start(folder()); assert.notEqual(s.port, 8096); await stop(s); await letGo(six) }
  }))
  test('PORT-3 its own port is taken', ours(async () => {
    const [other, own] = await crowd(), dir = folder(); let s = await start(dir); assert.equal(s.port, own); await stop(s)
    const thief = await hold(own); s = await start(dir); assert.ok(s.port && s.port !== own && s.port !== 8096); assert.match(s.said, new RegExp(`usual port ${own}`)); await stop(s); await letGo(thief)
    s = await start(dir); assert.equal(s.port, own); await stop(s); await letGo(other)
  }))
  test('PORT-4 a port that was asked for', ours(async () => {
    const [other, next] = await crowd(), dir = folder(); let s = await start(dir, '--port', '8096'); assert.deepEqual([s.port, s.code], [null, 1]); assert.match(s.said, other ? /port 8096 is taken by Jellyfin/ : /port 8096 is taken/)
    const far = ALL.at(-1); if (next !== far && await free(far)) { s = await start(dir, '--port', `${far}`); assert.equal(s.port, far); await stop(s); s = await start(dir); assert.equal(s.port, next, 'it was kept'); await stop(s) } await letGo(other)
  }))
  test('PORT-5 no port is left', ours(async () => {
    const mine = []; for (const p of ALL) mine.push(await hold(p)); const s = await start(folder()); assert.deepEqual([s.port, s.code], [null, 1]); assert.match(s.said, /8096 to 8105/); for (const h of mine) await letGo(h)
  }))
  test('PORT-6 one server for each folder', ours(async () => {
    const dir = folder(), s = await start(dir); assert.ok(s.port); for (const args of [[], ['--port', `${await freePort()}`]]) { const two = await start(dir, ...args); assert.deepEqual([two.port, two.code], [null, 1]); assert.match(two.said, /already/) }
    // One that was killed leaves nothing in the way.
    s.p.kill('SIGKILL'); await s.over; const again = await start(dir); assert.equal(again.port, s.port); await stop(again)
  }))
})

// On a server of its own, because it restarts it and changes how long Jellyfin waits.
describe('being found', 90000, ({ test }) => {
  // Only one program on a computer can be found, so these need the port for themselves, and ours 8096 as well.
  const open = (kind, port, host) => new Promise(done => { const s = kind === 'udp' ? createSocket('udp4') : createServer(); s.on('error', () => done(null)); kind === 'udp' ? s.bind(port, host, () => done(s)) : s.listen(port, host, () => done(s)) })
  const free = async () => { for (const [kind, port] of [['udp', 7359], ...TARGET === 'peebee' ? [['tcp', 8096]] : []]) { const s = await open(kind, port, '0.0.0.0'); if (!s) return false; await new Promise(r => s.close(r)) } return true }
  const withServer = async (open, f) => {
    const s = new Server(); s.dir = mkdtempSync(join(tmp, 'found-')); s.port = TARGET === 'peebee' ? 8096 : await freePort(); s.url = `http://127.0.0.1:${s.port}`; s.public = open
    try { await s.start(); await f(s) } finally { s.proc.kill('SIGTERM'); await s.exited }
  }
  const alone = f => async t => await free() ? f(t) : t.skip('another server is running here')

  test('FOUND-1 apps find the server', alone(() => withServer(true, async s => {
    let got = []; await until('an answer', async () => (got = await lookFor()).length, 20000)
    const { Id, ServerName } = await (await fetch(`${s.url}/System/Info/Public`)).json(), mine = a => ({ Address: `http://${a}:${s.port}`, Id, Name: ServerName, EndpointAddress: null }); assert.deepEqual(got, [mine('127.0.0.1')])
    // Everybody on the network is asked at once. The address is the one that the asker can reach.
    const lan = Object.values(networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))
    if (lan) assert.deepEqual(await lookFor(undefined, { to: '255.255.255.255' }), [mine(lan.address)])
    const [loud, more, ...none] = await Promise.all(['WHO IS JELLYFINSERVER?', 'Hello! Who is JellyfinServer? I am a television', 'who is JellyfinServer', 'who is EmbyServer?', '', '\xff\0'].map(w => lookFor(w)))
    assert.equal(loud.length, 1); assert.equal(more.length, 1); assert.deepEqual(none, [[], [], [], []])
    assert.deepEqual((await Promise.all(Array.from({ length: 50 }, () => lookFor()))).map(a => a.length), Array(50).fill(1))
  })))
  test('FOUND-2 not when nobody else could open it', alone(() => withServer(false, async () => assert.deepEqual(await lookFor(), []))))
  test('FOUND-4 another program answers already', alone(async () => {
    const other = await open('udp', 7359, '0.0.0.0'); other.on('message', (m, r) => other.send('{"Name":"den"}', r.port, r.address))
    try { await withServer(true, async s => { assert.deepEqual(await lookFor(), [{ Name: 'den' }]); assert.equal((await fetch(`${s.url}/System/Info/Public`)).status, 200); if (TARGET === 'peebee') assert.match(s.log, /won't find this one.*port 8096/s) }) } finally { other.close() }
  }))
  test('DIFF-1541 a question from the internet', async t => {
    if (spawnSync('unshare', ['-rn', 'true']).status !== 0) return t.skip('no network of its own to be had here')
    const p = spawnSync('unshare', ['-rn', process.execPath, join(dirname(fileURLToPath(import.meta.url)), 'found.mjs')], { encoding: 'utf8' }); assert.equal(p.status, 0, p.stderr)
    const { home, away } = JSON.parse(p.stdout); assert.equal(home[0].Address, 'http://192.168.7.5:8096'); assert.equal(away.length, TARGET === 'jellyfin' ? 1 : 0)
  })
})

describe('noticing changes', 60000, ({ test, before, after }) => {
  let s, a, root, quiet, away
  const clip = file('A Green Sea (2005)'), other = file('Long Drift (2010)'), listed = async () => names(await a.movies())
  const put = (dir, n, from = clip) => { mkdirSync(join(dir, n), { recursive: true }); copyFileSync(from, join(dir, n, `${n}.mp4`)) }
  const sees = (n, ms = 12000) => until(`${n} to be noticed`, async () => (await listed()).includes(n), ms), loses = n => until(`${n} to go`, async () => !(await listed()).includes(n), 12000)
  before(async () => {
    s = await Server.fresh(); await finishSetup(s.url); a = await new Api(s.url).as('e2e-notice')
    if (TARGET === 'jellyfin') { const c = (await a.get('/System/Configuration')).json; await a.post('/System/Configuration', { ...c, LibraryMonitorDelay: 1, LibraryUpdateDuration: 1 }) }
    ;[root, quiet, away] = ['watched', 'quiet', 'away'].map(n => { const d = join(tmp, n); mkdirSync(d); put(d, `First ${n} (2001)`); return d })
    for (const d of [root, quiet, away]) assert.equal((await addLibrary(a, d.split('/').at(-1), 'movies', d, d !== quiet)).status, 204)
    await scan(a, 'the first films', async () => (await listed()).length === 3); await sleep(TARGET === 'jellyfin' ? 3000 : 200)
  })
  after(() => s?.close())
  test('LIB-12 DIFF-28 a film is noticed once it is whole', async () => {
    const n = 'Slow (2002)', whole = readFileSync(clip), part = Math.ceil(whole.length / 10), at = Date.now(); mkdirSync(join(root, n))
    const f = openSync(join(root, n, `${n}.mp4`), 'w')
    for (let i = 0; i < 10; i++) { writeSync(f, whole, i * part, Math.min(part, whole.length - i * part)); await sleep(250); assert.ok(!(await listed()).includes('Slow'), 'listed too early') }
    closeSync(f)
    // Jellyfin lists the title before it knows the length. Peebee knows both at once.
    const slow = await until('Slow to be noticed', async () => {
      const m = await a.movie('Slow')
      return (TARGET === 'peebee' || m.RunTimeTicks > 0) && m
    }, 12000)
    assert.ok(slow.RunTimeTicks > 0)
    assert.equal(slow.RunTimeTicks, (await a.movie('First watched')).RunTimeTicks)
    // With Jellyfin the wait was cut to a second in `before`. It is a minute unless someone changes it.
    if (TARGET === 'peebee') assert.ok(Date.now() - at < 5500, `${Date.now() - at} ms`)
  })
  test('LIB-13 renamed, replaced and removed', async () => {
    put(root, 'Old Name (2003)'); await sees('Old Name')
    renameSync(join(root, 'Old Name (2003)'), join(root, 'New Name (2003)')); await sees('New Name'); await loses('Old Name')
    const f = join(root, 'New Name (2003)/New Name (2003).mp4'), was = await until('its length', async () => (await a.movie('New Name')).RunTimeTicks)
    copyFileSync(other, f); await until('the longer copy', async () => (await a.movie('New Name')).RunTimeTicks > was, 12000)
    rmSync(join(root, 'New Name (2003)'), { recursive: true }); await loses('New Name'); assert.ok((await listed()).includes('First watched'))
  })
  test('DIFF-19 a film stays listed while a better copy of it is written', async () => {
    // There it is a new film.
    if (TARGET === 'jellyfin') return
    const n = 'Better Copy (2004)', d = join(root, n); put(root, n); await sees('Better Copy'); const { Id } = await a.movie('Better Copy'), { DateCreated } = await a.item(Id)
    rmSync(join(d, `${n}.mp4`)); const f = openSync(join(d, `${n} 1080p.mp4`), 'w'), whole = readFileSync(other)
    for (let i = 0; i < 9; i++) { writeSync(f, whole, i * 1000, 1000); await sleep(250); assert.ok((await listed()).includes('Better Copy'), `gone after ${i * 250} ms`) }
    writeSync(f, whole, 9000); closeSync(f)
    const now = await until('the better copy', async () => { const m = await a.item(Id); return m.RunTimeTicks > 3e9 && m }, 12000); assert.equal(now.DateCreated, DateCreated)
  })
  test('LIB-13 a new version stays listed after a restart', async () => {
    const n = 'Two Kinds (2005)', count = async () => (await a.item((await a.movie('Two Kinds')).Id)).MediaSources.length; put(root, n); await sees('Two Kinds')
    copyFileSync(clip, join(root, n, `${n} - 720p.mp4`)); await until('both versions', async () => (await count()) === 2, 12000)
    await s.restart(); for (const end = Date.now() + 1000; Date.now() < end; await sleep(50)) assert.equal(await count(), 2)
  })
  test('LIB-13 a picture put beside a film that is listed', async () => {
    const has = async () => !!(await a.movie('First watched')).ImageTags?.Primary; assert.equal(await has(), false)
    copyFileSync(`${MEDIA}/movies/Red Tide (2019)/poster.jpg`, join(root, 'First watched (2001)/poster.jpg'))
    await until('the picture', has, 12000)
  })
  test('LIB-14 a library that is only scanned when asked', async () => {
    assert.deepEqual((await a.get('/Library/VirtualFolders')).json.map(l => [l.Name, l.LibraryOptions.EnableRealtimeMonitor]).sort(), [['away', true], ['quiet', false], ['watched', true]])
    put(quiet, 'Unasked (2004)'); put(root, 'Marker One (2004)'); await sees('Marker One'); await sleep(1500); assert.ok(!(await listed()).includes('Unasked'))
    await scan(a, 'the unasked one', async () => (await listed()).includes('Unasked'))
  })
  test('SYS-7407 Radarr says what came and what went', async () => {
    const at = '/Library/Media/Updated', { json: { Items: had } } = await a.get('/Auth/Keys'), key = async () => (await a.get('/Auth/Keys')).json.Items.find(k => !had.some(h => h.AccessToken === k.AccessToken)); await a.post('/Auth/Keys?app=Radarr'); const { AccessToken } = await key()
    // As Radarr sends it, with small letters.
    const say = async (body, token = AccessToken) => (await fetch(s.url + at, { method: 'POST', headers: { 'Content-Type': 'application/json', ...token && { Authorization: `MediaBrowser Token="${token}"` } }, body: JSON.stringify(body) })).status, tell = (updateType, ...path) => say({ updates: [{ path: join(...path), updateType }] })
    assert.deepEqual([await say({}, ''), await say({}), await say([]), await say({ updates: null }), await say({ updates: [{}] }), await say({ updates: [{ path: '' }] }), await tell('Created', '/etc/passwd'), await tell('Created', `${quiet}x`, 'y')], [401, 204, 400, 400, 400, 400, 204, 204])
    put(quiet, 'Not Told (2005)'); put(quiet, 'Told (2005)'); put(quiet, 'Told Too (2005)'); assert.equal(await tell('Created', quiet, 'Told (2005)'), 204); assert.equal(await tell('Modified', quiet, 'Told Too (2005)/Told Too (2005).mp4'), 204); await sees('Told'); await sees('Told Too')
    rmSync(join(quiet, 'Told (2005)'), { recursive: true }); assert.equal(await tell('Deleted', quiet, 'Told (2005)'), 204); await loses('Told'); assert.ok((await listed()).includes('Told Too'))
    // The whole library.
    assert.equal(await tell('Modified', quiet), 204); await sees('Not Told'); for (const n of ['Not Told (2005)', 'Told Too (2005)']) rmSync(join(quiet, n), { recursive: true }); await scan(a, 'them to go', async () => !(await listed()).some(n => /Told/.test(n)))
  })
  test('LIVE-6 open apps hear about films that come and go', async () => {
    const w = new WebSocket(`${s.url.replace('http', 'ws')}/socket?ApiKey=${a.token}&deviceId=${a.device}`), heard = []; w.onmessage = m => heard.push(JSON.parse(m.data)); await new Promise((yes, no) => { w.onopen = yes; w.onerror = no })
    const all = k => heard.filter(m => m.MessageType === 'LibraryChanged').flatMap(m => m.Data[k])
    try {
      put(root, 'Heard Of (2004)'); await sees('Heard Of'); const { Id } = await a.movie('Heard Of'); await until('the news', () => all('ItemsAdded').includes(Id), 12000)
      rmSync(join(root, 'Heard Of (2004)'), { recursive: true }); await until('the film to go', () => all('ItemsRemoved').includes(Id), 12000)
      if (process.env.SHOW) console.log(JSON.stringify(heard, null, 1))
    } finally { w.close() }
  })
  test('LIMIT-7 nobody hears of films that they may not see', async () => {
    const u = (await a.post('/Users/New', { Name: 'deaf', Password: 'deaf-Pass' })).json, only = (await a.get('/UserViews')).json.Items.find(l => l.Name === 'away').Id
    assert.equal((await a.post(`/Users/${u.Id}/Policy`, { ...u.Policy, EnableAllFolders: false, EnabledFolders: [only] })).status, 204); const deaf = await a.as('deaf', 'deaf', 'deaf-Pass'), open = []
    const listen = async who => { const w = new WebSocket(`${s.url.replace('http', 'ws')}/socket?ApiKey=${who.token}&deviceId=${who.device}`), all = []; open.push(w); w.onmessage = m => all.push(m.data); await new Promise((yes, no) => { w.onopen = yes; w.onerror = no }); return id => all.some(m => m.includes('LibraryChanged') && m.includes(id)) }
    try {
      const mine = await listen(a), theirs = await listen(deaf); put(root, 'Secret (2004)'); await sees('Secret'); const { Id } = await a.movie('Secret'); await until('the news', () => mine(Id), 12000); await sleep(500); assert.ok(!theirs(Id))
      put(away, 'Shared (2004)'); await sees('Shared'); const shared = (await a.movie('Shared')).Id; await until('the other news', () => theirs(shared), 12000)
    } finally { for (const w of open) w.close() }
  })
  test('DIFF-27 a folder that goes away and is made anew', async () => {
    renameSync(away, `${away}-gone`); const wait = TARGET === 'jellyfin' ? 2500 : 1300; await sleep(wait); assert.ok((await listed()).includes('First away'), 'what was there is kept')
    mkdirSync(away); put(away, 'First away (2001)'); await sleep(wait); put(away, 'Second away (2002)')
    const seen = await sees('Second away', 6000).then(() => true, () => false); assert.equal(seen, differs({ jellyfin: false, peebee: true }))
  })
  test('DIFF-27 a linked folder that goes away and is made anew', async () => {
    const wait = TARGET === 'jellyfin' ? 2500 : 1300, far = join(tmp, 'far'), linked = join(far, 'in/linked'); put(linked, 'First linked (2001)'); symlinkSync(linked, join(root, 'linked'))
    // A whole library may be such a link, too.
    symlinkSync(linked, join(tmp, 'door')); assert.equal((await addLibrary(a, 'door', 'movies', join(tmp, 'door'), true)).status, 204); await a.post('/Library/Refresh'); const both = (n, ms) => until(`${n} in both`, async () => (await listed()).filter(x => x === n).length === 2, ms); await both('First linked', 30000)
    // What it is in goes too.
    rmSync(far, { recursive: true }); await sleep(wait); put(linked, 'Second linked (2002)')
    const seen = await both('Second linked', 6000).then(() => true, () => false); assert.equal(seen, differs({ jellyfin: false, peebee: true }))
  })
  test('DIFF-26 films that came while it was off', async () => {
    await s.stop(); put(root, 'Night Shift (2005)'); await s.start()
    const seen = await sees('Night Shift', 6000).then(() => true, () => false); assert.equal(seen, differs({ jellyfin: false, peebee: true }))
  })
})

describe('signing in', 60000, ({ test, before }) => {
  before(signedIn)
  // Every 127.x.x.x address is this computer, so the tests can come from several.
  const from = (localAddress, name, Pw, { device = `d${localAddress}`, headers = {}, path = '/Users/AuthenticateByName', method = 'POST' } = {}) => new Promise((done, fail) => {
    const u = new URL(server.url), body = JSON.stringify({ Username: name, Pw })
    const q = request({ host: u.hostname, port: u.port, method, path, localAddress, headers: { Authorization: deviceHeader(device), 'Content-Type': 'application/json', 'Content-Length': body.length, ...headers } }, r => { r.resume(); r.on('end', () => done({ status: r.statusCode, wait: +r.headers['retry-after'] })) })
    q.on('error', fail); q.end(body)
  })
  test('AUTH-1 APPS-171 a sign-in returns a token, the user and a session', async () => {
    const r = await new Api(server.url, 'auth-1').signIn()
    assert.equal(r.status, 200); assert.match(r.json.AccessToken, /^[0-9a-f]{32}$/)
    assert.equal(r.json.User.Name, USER); assert.equal(r.json.SessionInfo.DeviceId, 'auth-1')
    // The one for Kodi leaves out the quotes, and writes the fields' names in its own way.
    const k = await api.post('/Users/AuthenticateByName', { username: USER, pw: PASS }, { headers: { Authorization: 'MediaBrowser Client=Kodi, Device=Living%20room%20%282%29, DeviceId=auth-1k, Version=2.2.0%2Bpy3' } }); assert.equal(k.status, 200)
    assert.deepEqual([k.json.SessionInfo.Client, k.json.SessionInfo.DeviceName, k.json.SessionInfo.DeviceId, k.json.SessionInfo.ApplicationVersion], ['Kodi', 'Living room (2)', 'auth-1k', '2.2.0+py3'])
    assert.equal((await api.get('/Users/Me', { headers: { Authorization: `MediaBrowser Client=Kodi, Token=${k.json.AccessToken}` } })).status, 200)
  })
  test('AUTH-2 names ignore case and passwords do not', async () => {
    const a = new Api(server.url, 'auth-2')
    assert.equal((await a.signIn(USER.toUpperCase(), PASS)).status, 200)
    assert.equal((await a.signIn(USER, PASS.toLowerCase())).status, 401)
  })
  test('AUTH-3 a wrong password looks the same as an unknown name', async () => {
    const a = new Api(server.url, 'auth-3'), wrong = await a.signIn(USER, 'nope'), unknown = await a.signIn('nobody', PASS)
    assert.deepEqual([wrong.status, unknown.status], [401, 401]); assert.equal(wrong.text, unknown.text)
  })
  test('DIFF-6 how long a refused sign-in takes', async () => {
    // Each from an address of its own, because guessing from one gets slower (DIFF-29).
    let n = 0; const time = async name => { const s = performance.now(); assert.equal((await from(`127.0.2.${++n}`, name, 'nope')).status, 401); return performance.now() - s }
    // The fastest of each, because a busy machine only makes them slower. When they disagree, more are tried.
    let real = Infinity, unknown = Infinity; const same = () => real / unknown > 0.67 && real / unknown < 1.5
    for (let i = 0; i < 5 || i < 30 && !same(); i++) { real = Math.min(real, await time(USER)); unknown = Math.min(unknown, await time(`nobody${i}`)) }
    assert.equal(same(), differs({ jellyfin: false, peebee: true }), `a real name takes ${(real / unknown).toFixed(2)} times as long`)
  })
  test('AUTH-4 broken sign-in requests are 400', async () => {
    const a = new Api(server.url, 'auth-4')
    assert.equal((await a.post('/Users/AuthenticateByName', '{nope', { raw: true })).status, 400)
    assert.equal((await a.post('/Users/AuthenticateByName', { Username: USER, Pw: PASS }, { anonymous: true })).status, 400)
  })
  test('AUTH-5 calls that need a user refuse missing and made-up tokens', async () => {
    const paths = ['/Users/Me', '/Items?recursive=true', '/UserViews', '/Shows/NextUp', '/UserItems/Resume', '/Library/VirtualFolders']
    for (const p of paths) {
      assert.equal((await api.anon().get(p)).status, 401, `${p} without a token`)
      assert.equal((await new Api(server.url, 'x', 'f'.repeat(32)).get(p)).status, 401, `${p} with a made-up token`)
    }
  })
  test('AUTH-6 the token may be in the header or the address', async () => {
    assert.equal((await api.get('/Users/Me')).status, 200)
    assert.equal((await api.get(`/Users/Me?ApiKey=${api.token}`, { anonymous: true })).status, 200)
  })
  test('AUTH-7 signing out ends the token', async () => {
    const a = await api.as('auth-7')
    assert.equal((await a.post('/Sessions/Logout')).status, 204); assert.equal((await a.get('/Users/Me')).status, 401)
  })
  test('AUTH-8 a new sign-in replaces only its own device\'s token', async () => {
    const old = await api.as('auth-8a'), other = await api.as('auth-8b'), fresh = await api.as('auth-8a')
    const seen = []; for (const a of [old, fresh, other]) seen.push((await a.get('/Users/Me')).status)
    assert.deepEqual(seen, [401, 200, 200])
  })
  test('AUTH-9 the right password works while others guess', async () => {
    const guesses = Promise.all(Array.from({ length: 40 }, (_, i) => from('127.0.1.1', USER, `guess ${i}`))); await sleep(50)
    const owner = from('127.0.1.2', USER, PASS); const t = performance.now(); assert.equal((await api.get('/Users/Me')).status, 200); assert.ok(TARGET === 'jellyfin' || performance.now() - t < 300)
    assert.equal((await owner).status, 200); for (const { status } of await guesses) assert.ok(status === 401 || (TARGET === 'peebee' && status === 429), `${status}`)
  })
  test('DIFF-29 guessing gets slower and slower', async () => {
    const known = await api.as('sofa'), seen = []; for (let i = 0; i < 8; i++) seen.push(await from('127.0.1.3', USER, `guess ${i}`))
    assert.deepEqual(seen.map(r => r.status), differs({ jellyfin: Array(8).fill(401), peebee: [401, 401, 401, 401, 401, 429, 429, 429] }))
    if (TARGET === 'peebee') { assert.ok(seen[5].wait >= 1); assert.equal((await from('127.0.1.3', USER, PASS)).status, 429, 'the right password, too early') }
    // The owner gets in from elsewhere, and from a device that is signed in already, even at the same address.
    assert.equal((await from('127.0.1.4', USER, PASS)).status, 200); assert.equal((await from('127.0.1.3', USER, PASS, { device: 'sofa' })).status, 200)
    if (TARGET === 'jellyfin') return
    await sleep(1100)
    assert.equal((await from('127.0.1.3', USER, 'guess again')).status, 401); assert.ok((await from('127.0.1.3', USER, 'and again')).wait >= 2); await sleep(2100)
    assert.equal((await from('127.0.1.3', USER, PASS)).status, 200); assert.equal((await from('127.0.1.3', USER, 'a slip')).status, 401); assert.equal((await from('127.0.1.3', USER, PASS)).status, 200)
  })
  test('AUTH-10 the address behind a proxy', async () => {
    const via = (who, first = '') => ({ headers: { 'X-Forwarded-For': `${first}${who}` } })
    for (let i = 0; i < 6; i++) await from('127.0.0.1', USER, `guess ${i}`, { device: 'far', ...via('203.0.113.7', `198.51.100.${i}, `) })
    // Whoever is behind the proxy can put anything in front, so only the last one counts.
    assert.equal((await from('127.0.0.1', USER, PASS, { device: 'far', ...via('203.0.113.7', '198.51.100.99, ') })).status, TARGET === 'peebee' ? 429 : 200)
    // Some proxies write a line of their own after the stranger's.
    assert.equal((await from('127.0.0.1', USER, PASS, { device: 'far', headers: { 'X-Forwarded-For': ['198.51.100.98', '203.0.113.7'] } })).status, TARGET === 'peebee' ? 429 : 200)
    assert.equal((await from('127.0.0.1', USER, PASS, { device: 'near', ...via('203.0.113.8') })).status, 200)
  })
})

describe('libraries and browsing', 60000, ({ test, before }) => {
  before(filled, { timeout: 120000 })

  test('LIB-1 added libraries are listed with their kind and folders', async () => {
    const all = (await api.get('/Library/VirtualFolders')).json
    assert.deepEqual(all.map(l => [l.Name, l.CollectionType, l.Locations]).sort(), [['Movies', 'movies', [`${MEDIA}/movies`]], ['Shows', 'tvshows', [`${MEDIA}/shows`]]])
  })
  test('LIB-17 looking through folders', async () => {
    const d = join(tmp, 'look'), q = encodeURIComponent, inside = async (path, more = '&includeDirectories=true') => { const r = await api.get(`/Environment/DirectoryContents?path=${q(path)}${more}`); return r.status === 200 ? r.json.map(e => [e.Name, e.Path, e.Type]) : r.status }
    for (const n of ['B b', 'a']) mkdirSync(join(d, n), { recursive: true }); writeFileSync(join(d, 'f.txt'), 'x'); symlinkSync(join(d, 'a'), join(d, 'link'))
    const folders = ['a', 'B b', 'link'].map(n => [n, join(d, n), 'Directory']), f = ['f.txt', join(d, 'f.txt'), 'File']
    assert.deepEqual(await inside(d), folders); assert.deepEqual(await inside(d, '&includeFiles=true'), [f]); assert.deepEqual(await inside(d, '&includeFiles=true&includeDirectories=true'), [...folders.slice(0, 2), f, folders[2]]); assert.deepEqual(await inside(d, ''), [])
    assert.deepEqual([await inside(join(d, 'gone')), await inside(join(d, 'f.txt')), await inside('')], [404, 404, 400])
    const [first] = (await api.get('/Environment/Drives')).json; assert.deepEqual([first.Path, first.Type], ['/', 'Directory']); assert.equal((await api.get('/Environment/DefaultDirectoryBrowser')).status, 200)
    for (const [p, up] of [[d, tmp], ['/tmp', '/'], ['/', null]]) assert.equal((await api.get(`/Environment/ParentPath?path=${q(p)}`)).json, up)
    const there = async (Path, IsFile) => (await api.post('/Environment/ValidatePath', { Path, IsFile })).status
    assert.deepEqual([await there(d), await there(d, false), await there(d, true), await there(f[1], true), await there(join(d, 'gone'))], [204, 204, 404, 204, 404])
    await api.post('/Users/New', { Name: 'looker', Password: 'look-Pass1' }); const guest = await api.as('looker', 'looker', 'look-Pass1')
    assert.deepEqual([(await guest.get(`/Environment/DirectoryContents?path=/`)).status, (await api.anon().get('/Environment/Drives')).status], [403, 401]); await api.del(`/Users/${guest.userId}`)
  })
  test('LIB-2 a folder that does not exist is refused', async () => {
    const r = await api.post('/Library/VirtualFolders?name=Ghost&collectionType=movies&paths=/no/such/folder', { LibraryOptions: {} })
    assert.equal(r.status, 400)
    assert.ok(!(await api.get('/Library/VirtualFolders')).json.some(l => l.Name === 'Ghost'))
  })
  test('LIB-7 names and years come from the folders', async () => {
    const m = await api.movie('Red Tide'), s = await api.show()
    assert.deepEqual([m.Name, m.ProductionYear, s.Name, s.ProductionYear], ['Red Tide (2019)', 2019, 'Fin Tales', 2020])
  })
  test('SYS-3 paths ignore case and IDs may have dashes', async () => {
    const { Id } = await api.movie('Red Tide'), dashed = Id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
    assert.equal((await api.get(`/iTEMS/${Id}`)).json.Id, Id); assert.equal((await api.get(`/Items/${dashed}`)).json.Id, Id)
  })
  test('SYS-1220 a long list is compressed for those who take it', async () => {
    const ask = how => api.get('/Items?recursive=true', { headers: { 'Accept-Encoding': how } }), small = await ask('gzip'), plain = await ask('identity')
    assert.deepEqual([small, plain].map(r => [r.headers.get('content-encoding'), r.headers.get('vary')]), [['gzip', 'Accept-Encoding'], [null, 'Accept-Encoding']])
    assert.deepEqual(small.json, plain.json)
  })
  test('SYS-4 a malformed ID is 400', async () => assert.equal((await api.get('/Items/not-an-id')).status, 400))
  test('BROWSE-1 libraries appear as views', async () => {
    const r = (await api.get(`/UserViews?userId=${api.userId}`)).json
    assert.deepEqual(r.Items.map(v => [v.Name, v.CollectionType, v.Type]).sort(), [['Movies', 'movies', 'CollectionFolder'], ['Shows', 'tvshows', 'CollectionFolder']])
  })
  test('BROWSE-2 a library lists its own children', async () => {
    const views = (await api.get(`/UserViews?userId=${api.userId}`)).json.Items, id = n => views.find(v => v.Name === n).Id
    assert.deepEqual((await api.items(`parentId=${id('Shows')}`)).Items.map(i => [i.Name, i.Type]), [['Fin Tales', 'Series']])
    assert.deepEqual([...new Set((await api.items(`parentId=${id('Movies')}`)).Items.map(i => i.Type))], ['Movie'])
  })
  const byName = ['Blue Reef', 'Deep Trench', 'A Green Sea', 'Long Drift', 'Red Tide']
  test('BROWSE-3 sorting by name skips the leading article', async () => {
    assert.deepEqual(names(await api.movies()), byName)
    assert.deepEqual(names(await api.movies('sortOrder=Descending')), byName.toReversed())
  })
  test('BROWSE-4 sorting by year', async () => {
    assert.deepEqual(names(await api.items('recursive=true&includeItemTypes=Movie&sortBy=ProductionYear')), ['A Green Sea', 'Long Drift', 'Red Tide', 'Blue Reef', 'Deep Trench'])
  })
  test('BROWSE-5 a window of a list keeps the full total', async () => {
    const r = await api.movies('startIndex=1&limit=2')
    assert.deepEqual([names(r), r.TotalRecordCount, r.StartIndex], [byName.slice(1, 3), 5, 1])
    const past = await api.movies('startIndex=99')
    assert.deepEqual([past.Items, past.TotalRecordCount], [[], 5])
    assert.deepEqual((await api.movies('limit=0')).Items, [])
  })
  test('BROWSE-6 DIFF-170 search finds part of a name', async () => {
    assert.deepEqual(names(await api.movies('searchTerm=TRENCH')), ['Deep Trench'])
    assert.deepEqual(names(await api.movies('searchTerm=zzz')), [])
    assert.deepEqual((await api.items('recursive=true&searchTerm=s01e02')).Items.map(i => i.Type), ['Episode'])
    // Some apps ask here while someone types.
    const hints = async q => { const { status, json: j } = await api.get(`/Search/Hints?userId=${api.userId}&${q}`); return status === 200 ? [j.TotalRecordCount, ...j.SearchHints.map(h => [h.Type, plain(h.Name), h.Series ?? ''].join(' ').trim())] : status }
    assert.deepEqual([await hints('searchTerm=TIDE'), await hints('searchTerm=s01e02'), await hints('searchTerm=fin&includeItemTypes=Series'), await hints('searchTerm=zzz'), await hints('searchTerm=')], [[1, 'Movie Red Tide'], [1, 'Episode Fin Tales S01E02 Fin Tales'], [1, 'Series Fin Tales'], [0], 400])
    assert.deepEqual(await hints('searchTerm=re&limit=1'), [differs({ jellyfin: 1, peebee: 4 }), 'Movie Red Tide'])
  })
  test('BROWSE-7 a search is never run as a query', async () => {
    for (const q of [`' OR 1=1 --`, `'; DROP TABLE items; --`]) assert.deepEqual(names(await api.movies(`searchTerm=${encodeURIComponent(q)}`)), [], q)
    assert.equal((await api.movies()).TotalRecordCount, 5)
  })
  test('BROWSE-8 an item describes its file and tracks', async () => {
    const m = await api.item((await api.movie('Deep Trench')).Id), src = m.MediaSources[0]
    assert.equal(src.Path, `${MEDIA}/movies/Deep Trench (2023)/Deep Trench (2023).mkv`)
    // Matroska's header doesn't say this. It is in the sound.
    assert.equal(src.MediaStreams.find(t => t.Type === 'Audio').BitRate, +probe(src.Path).streams.find(t => t.codec_type === 'audio').bit_rate)
    assert.match(m.Container, /mkv|matroska/)
    assert.ok(Math.abs(m.RunTimeTicks / 1e7 - 14) < 0.2, `${m.RunTimeTicks}`)
    assert.deepEqual(src.MediaStreams.map(t => [t.Index, t.Type, t.Codec]), [[0, 'Video', 'hevc'], [1, 'Audio', 'ac3'], [2, 'Subtitle', 'subrip']])
    const [v, , s] = src.MediaStreams
    assert.deepEqual([v.Width, v.Height, s.Language], [320, 180, 'eng'])
  })
  test('BROWSE-9 an unknown item is 404', async () => assert.equal((await api.get(`/Items/${NOWHERE}?userId=${api.userId}`)).status, 404))
  test('BROWSE-10 latest has films and shows', async () => {
    const all = (await api.get(`/Items/Latest?userId=${api.userId}`)).json
    assert.deepEqual(all.map(i => plain(i.Name)).sort(), [...byName, 'Fin Tales'].sort())
    assert.deepEqual([...new Set(all.map(i => i.Type))].sort(), ['Movie', 'Series'])
    assert.equal((await api.get(`/Items/Latest?userId=${api.userId}&limit=2`)).json.length, 2)
  })
  test('BROWSE-13 a search puts names that start with the text first', async () => {
    assert.deepEqual(names(await api.items('recursive=true&includeItemTypes=Movie&searchTerm=re')), ['Red Tide', 'Blue Reef', 'Deep Trench', 'A Green Sea'])
  })
  test('BROWSE-14 items by ID, and repeated parameters', async () => {
    const id = async n => (await api.movie(n)).Id, [red, deep] = [await id('Red Tide'), await id('Deep Trench')]
    for (const q of [`ids=${red},${deep}`, `ids=${red}&ids=${deep}`]) assert.deepEqual(names(await api.items(q)), ['Red Tide', 'Deep Trench'], q)
    for (const q of ['includeItemTypes=Movie,Series', 'includeItemTypes=Movie&includeItemTypes=Series']) assert.equal((await api.items(`recursive=true&${q}`)).TotalRecordCount, 6, q)
  })
  test('BROWSE-15 the top of everything is the libraries', async () => {
    const all = (await api.items('')).Items.filter(i => i.Type === 'CollectionFolder'); assert.deepEqual(names({ Items: all }), ['Movies', 'Shows'])
  })
  test('BROWSE-16 a list says more only when asked', async () => {
    const short = (await api.movies()).Items[0], long = (await api.movies('fields=MediaSources,Path')).Items[0]
    assert.deepEqual([short.MediaSources, short.Path], [undefined, undefined]); assert.equal(long.MediaSources.length, 1); assert.match(long.Path, /Blue Reef/)
  })
  test('BROWSE-16 odd fields spoil nothing', async () => {
    // The server keeps what it has written, by what was asked for. So these are asked before the film itself is.
    for (const f of ['*', '!', '-', '!*']) assert.equal((await api.get(`/Items?userId=${api.userId}&recursive=true&fields=${encodeURIComponent(f)}`)).status, 200)
    const { Id } = await api.movie('Blue Reef'), film = await api.item(Id); assert.equal(film.MediaSources?.length, 1); assert.ok(film.Path && film.MediaStreams)
    assert.equal((await api.items('recursive=true&includeItemTypes=Movie&fields=CanDownload')).Items[0].CanDownload, true)
  })
  test('SHOW-8 episodes from a given one, or beside it', async () => {
    const e = await api.episodes(), find = async q => (await api.episodes(q)).map(x => [x.ParentIndexNumber, x.IndexNumber])
    assert.deepEqual(await find(`startItemId=${e[1].Id}`), [[1, 2], [2, 1]]); assert.deepEqual(await find(`startItemId=${e[1].Id}&startIndex=1`), [[2, 1]]); assert.deepEqual(await find(`startItemId=${NOWHERE}`), [])
    assert.deepEqual(await find(`adjacentTo=${e[0].Id}`), [[1, 1], [1, 2]]); assert.deepEqual(await find(`adjacentTo=${e[1].Id}`), [[1, 1], [1, 2], [2, 1]])
    assert.deepEqual(await find('isMissing=true'), []); assert.equal((await find('isMissing=false')).length, 3)
  })
  test('DIFF-21 DIFF-22 kinds left out, and accented first letters', async () => {
    const all = names(await api.movies())
    assert.deepEqual(names(await api.movies('excludeItemTypes=Movie')), differs({ jellyfin: all, peebee: [] }))
    assert.deepEqual(names(await api.movies(`nameStartsWith=${encodeURIComponent('Ŕ')}`)), differs({ jellyfin: [], peebee: ['Red Tide'] }))
  })
  test('BROWSE-17 lists narrowed by year, letter and kind', async () => {
    const red = (await api.movie('Red Tide')).Id, find = async q => names(await api.movies(`sortBy=SortName&${q}`))
    for (const [q, want] of [['years=2019,2021', ['Blue Reef', 'Red Tide']], ['nameStartsWith=r', ['Red Tide']], ['nameStartsWithOrGreater=L', ['Long Drift', 'Red Tide']], ['nameLessThan=D', ['Blue Reef']],
      ['mediaTypes=Audio', []], ['mediaTypes=Video&years=2019', ['Red Tide']], [`excludeItemIds=${red}&nameStartsWithOrGreater=L`, ['Long Drift']]]) assert.deepEqual(await find(q), want, q)
    for (const [q, want] of [['', ['Red Tide']], ['&excludeItemTypes=Movie', []]]) assert.deepEqual(names(await api.items(`recursive=true&years=2019${q}`)), want, q)
  })
  test('BROWSE-19 parameters left empty', async () => {
    const r = await api.get(`/Items?userId=${api.userId}&recursive=true&includeItemTypes=Movie&limit=&startIndex=&parentId=&searchTerm=`)
    assert.equal(r.status, 200); assert.equal(r.json.Items.length, 5)
    const blank = await api.get(`/Items?userId=${api.userId}&recursive=true&includeItemTypes=Movie&limit=%20&startIndex=%20&parentId=%20`); assert.deepEqual([blank.status, blank.json.Items?.length], [200, 5])
  })
  test('BROWSE-20 what nothing here has', async () => {
    const none = [...['genres', 'tags', 'studios', 'artists', 'person', 'officialRatings'].map(k => `${k}=x`), ...['genreIds', 'studioIds', 'personIds', 'artistIds', 'albumArtistIds', 'albumIds'].map(k => `${k}=${NOWHERE}`), 'minCommunityRating=2', 'maxPremiereDate=2030-01-01T00:00:00Z', 'seriesStatus=Ended', 'locationTypes=Virtual', 'videoTypes=Dvd',
      ...['hasThemeSong', 'hasThemeVideo', 'hasSpecialFeature', 'hasTrailer', 'hasOfficialRating', 'hasOverview', 'hasImdbId', 'hasTmdbId', 'hasTvdbId', 'isUnaired', 'isSeries', 'isNews', 'isKids', 'isSports', 'isLocked', 'isPlaceHolder', 'is3D'].map(k => `${k}=true`)]
    for (const q of none) assert.deepEqual(names(await api.movies(q)), [], q)
    for (const k of ['hasTrailer', 'hasOverview', 'hasImdbId', 'isKids', 'isLocked', 'is3D']) assert.equal((await api.movies(`${k}=false`)).Items.length, 5, k)
    assert.equal((await api.movies('locationTypes=FileSystem&videoTypes=VideoFile')).Items.length, 5)
  })
  test('BROWSE-21 DIFF-1130 lists narrowed by what is in the files', async () => {
    const find = async q => names(await api.movies(q)), all = await find(''), wide = (await api.movies('fields=MediaStreams,Width,Height')).Items.map(i => [plain(i.Name), i.MediaStreams.find(s => s.Type === 'Video').Width, i.MediaStreams.some(s => s.Type === 'Subtitle')])
    for (const w of [0, 321, 5000]) { assert.deepEqual(await find(`minWidth=${w}`), wide.filter(x => x[1] >= w).map(x => x[0]), `at least ${w}`); assert.deepEqual(await find(`maxWidth=${w || 1}`), wide.filter(x => x[1] <= (w || 1)).map(x => x[0]), `at most ${w}`) }
    assert.deepEqual(await find('hasSubtitles=true'), wide.filter(x => x[2]).map(x => x[0])); assert.deepEqual(await find('hasSubtitles=false'), wide.filter(x => !x[2]).map(x => x[0]))
    assert.deepEqual(await find('imageTypes=Primary'), ['Red Tide']); assert.deepEqual(await find('imageTypes=Backdrop'), []); assert.deepEqual(await find('is4K=true'), []); assert.deepEqual(await find('is4K=false'), differs({ jellyfin: [], peebee: all }))
    assert.deepEqual(await find(`adjacentTo=${(await api.movie('A Green Sea')).Id}`), ['Deep Trench', 'A Green Sea', 'Long Drift'])
    // A show has what any of its episodes has.
    for (const type of ['Series', 'Season']) for (const [q, n] of [['audioLanguages=und', 1], ['audioLanguages=jpn', 0], ['hasSubtitles=true', 0], ['hasSubtitles=false', 1], ['isHd=true', 0], ['isHd=false', 1]]) assert.equal((await api.items(`recursive=true&includeItemTypes=${type}&${q}`)).Items.length, n && (type === 'Season' ? 2 : 1), `${type} ${q}`)
    const episodes = async q => names(await api.items(`recursive=true&includeItemTypes=Episode&sortBy=SortName&${q}`)); assert.deepEqual(await episodes('indexNumber=1'), ['Fin Tales S01E01', 'Fin Tales S02E01']); assert.deepEqual(await episodes('parentIndexNumber=2'), ['Fin Tales S02E01'])
  })
  test('BROWSE-22 BROWSE-23 DIFF-1131 pages of libraries, and counts', async () => {
    const page = async q => { const { Items, TotalRecordCount: n, StartIndex: s } = await api.items(q); return [Items.map(i => i.Name).filter(x => x !== 'Playlists').length, s] }
    assert.deepEqual(await page('limit=1'), differs({ jellyfin: [2, 0], peebee: [1, 0] })); assert.equal((await page('startIndex=100'))[1], 100); assert.equal((await api.items('recursive=true&startIndex=100')).StartIndex, 100)
    const { Id } = await api.movie('Blue Reef'); await api.favourite(Id); const n = (await api.get(`/Items/Counts?userId=${api.userId}&isFavorite=true`)).json; assert.deepEqual([n.MovieCount, n.SeriesCount, n.EpisodeCount], [1, 0, 0])
    assert.deepEqual([names(await api.movies('filters=IsFavoriteOrLikes')), names(await api.movies('filters=Likes'))], [['Blue Reef'], []]); await api.favourite(Id, false)
  })
  test('SHOW-1 seasons and episodes are in order', async () => {
    const seasons = (await api.get(`/Shows/${(await api.show()).Id}/Seasons?userId=${api.userId}`)).json.Items
    assert.deepEqual(seasons.map(s => [s.Name, s.IndexNumber]), [['Season 1', 1], ['Season 2', 2]])
    assert.deepEqual((await api.episodes()).map(e => [e.ParentIndexNumber, e.IndexNumber, e.SeriesName]), [[1, 1, 'Fin Tales'], [1, 2, 'Fin Tales'], [2, 1, 'Fin Tales']])
    assert.equal((await api.get(`/Shows/${(await api.movie('Red Tide')).Id}/Episodes?userId=${api.userId}`)).status, 404)
  })
  test('SHOW-2 episodes of one season', async () => {
    const seasons = (await api.get(`/Shows/${(await api.show()).Id}/Seasons?userId=${api.userId}`)).json.Items
    assert.deepEqual((await api.episodes(`seasonId=${seasons[1].Id}`)).map(e => [e.ParentIndexNumber, e.IndexNumber]), [[2, 1]])
  })
  test('IMG-1 a poster beside the film is its image, with no sign-in', async () => {
    const m = await api.movie('Red Tide'); assert.ok(m.ImageTags.Primary)
    const r = await api.anon().get(`/Items/${m.Id}/Images/Primary`, { anonymous: true })
    assert.equal(r.status, 200); assert.match(r.type, /^image\/jpeg/)
    const f = join(tmp, 'poster.jpg'); writeFileSync(f, r.buf)
    const { width, height } = probe(f).streams[0]; assert.deepEqual([width, height], [200, 300])
  })
  test('DIFF-760 DIFF-761 the quality and the kind of a smaller picture', async () => {
    const at = `/Items/${(await api.movie('Red Tide')).Id}/Images/Primary?maxWidth=150`, bytes = async q => (await api.get(at + q)).buf
    assert.ok((await bytes('')).equals(await bytes(differs({ jellyfin: '&quality=100', peebee: '&quality=90' })))); assert.ok(!(await bytes('&quality=90')).equals(await bytes('&quality=100')))
    const r = await fetch(api.url + at, { headers: { Accept: 'image/avif,image/webp,*/*' } }); await r.arrayBuffer()
    assert.match(r.headers.get('content-type'), differs({ jellyfin: /webp/, peebee: /jpeg/ }))
  })
  test('DIFF-13 item IDs on another server with the same files', { timeout: 120000 }, async () => {
    const other = await readyServer()
    try {
      const ids = async a => (await a.movies()).Items.map(i => i.Id), [here, there] = [await ids(api), await ids(other.admin)]
      assert.equal(here.some(id => there.includes(id)), differs({ jellyfin: true, peebee: false }))
    } finally { await other.server.close() }
  })
  test('IMG-2 a missing image is 404', async () => {
    assert.equal((await api.get(`/Items/${(await api.movie('Red Tide')).Id}/Images/Logo`)).status, 404)
    assert.equal((await api.get(`/Items/${NOWHERE}/Images/Primary`)).status, 404)
  })
})

describe('mixed libraries', 60000, ({ test, before }) => {
  before(signedIn)
  test('LIB-1120 leaving out the kind also makes a mixed library', async () => {
    const root = join(tmp, 'untyped')
    mkdirSync(root)
    assert.equal((await api.post(`/Library/VirtualFolders?name=Untyped&refreshLibrary=false&paths=${encodeURIComponent(root)}`, { LibraryOptions: { EnableRealtimeMonitor: false } })).status, 204)
    try {
      const lib = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Untyped')
      assert.equal(lib.CollectionType, undefined)
      const view = (await api.get('/UserViews')).json.Items.find(v => v.Id === lib.ItemId)
      assert.equal(view.CollectionType, undefined)
    } finally { await api.del('/Library/VirtualFolders?name=Untyped&refreshLibrary=false') }
  })
  test('LIB-1120 films and shows share a mixed library', async () => {
    const root = join(tmp, 'together')
    for (const name of ['Shore (2001)/Shore (2001)', 'Solo S01E01', 'Islands (1971)/Season 1/Islands S01E02']) {
      const path = join(root, name + '.mp4')
      mkdirSync(dirname(path), { recursive: true }); copyFileSync(file('Red Tide (2019)'), path)
    }
    assert.equal((await addLibrary(api, 'Together', 'mixed', root)).status, 204)
    try {
      const lib = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Together')
      assert.equal(lib.CollectionType, 'mixed')
      const view = (await api.get('/UserViews')).json.Items.find(v => v.Id === lib.ItemId)
      assert.deepEqual([view.Name, view.Type, view.CollectionType], ['Together', 'CollectionFolder', undefined])
      const list = async q => (await api.items(`parentId=${lib.ItemId}&${q}`)).Items
      const files = () => list('recursive=true&includeItemTypes=Movie,Episode')
      await scan(api, 'the films and episode', async () => (await files()).filter(i => i.RunTimeTicks > 0).length === 3)
      const top = await list('')
      assert.deepEqual(top.map(i => [i.Type, i.Name]).sort(), [['Movie', 'Shore (2001)'], ['Movie', 'Solo S01E01'], ['Series', 'Islands']])
      const series = top.find(i => i.Type === 'Series'), episode = (await files()).find(i => i.Type === 'Episode')
      assert.equal(series.ProductionYear, undefined)
      assert.deepEqual([episode.SeriesId, episode.ParentIndexNumber, episode.IndexNumber], [series.Id, 1, 2])
    } finally { await api.del('/Library/VirtualFolders?name=Together&refreshLibrary=true') }
  })
})

describe('playing the original file', 60000, ({ test, before }) => {
  let red, url
  before(async () => { await filled(); red = await api.movie('Red Tide'); url = `/Videos/${red.Id}/stream.mp4?static=true` })
  test('PLAY-1 the file arrives unchanged', async () => {
    const r = await api.get(url)
    assert.equal(r.status, 200); assert.match(r.type, /^video\/mp4/); assert.ok(r.buf.equals(readFileSync(file('Red Tide (2019)'))))
    assert.equal(r.headers.get('content-length'), `${r.buf.length}`)
  })
  test('PLAY-750 a file to save', async () => {
    const all = readFileSync(file('Red Tide (2019)')), show = (await api.show()).Id, get = (id, what, o) => api.get(`/Items/${id}/${what}`, o), as = r => r.headers.get('content-disposition')
    const [d, f] = [await get(red.Id, 'Download'), await get(red.Id, 'File')]; assert.deepEqual([d.status, d.buf.equals(all), as(d), f.status, f.buf.equals(all), as(f)], [200, true, "attachment; filename=\"Red Tide (2019).mp4\"; filename*=UTF-8''Red%20Tide%20%282019%29.mp4", 200, true, null])
    const part = await get(red.Id, 'Download', { headers: { Range: 'bytes=10-19' } }); assert.deepEqual([part.status, part.buf.equals(all.subarray(10, 20))], [206, true])
    assert.deepEqual([(await get(show, 'Download')).status, (await get(show, 'File')).status, (await get(NOWHERE, 'Download')).status, (await get(red.Id, 'Download', { anonymous: true })).status], [400, 404, 404, 401])
  })
  test('PLAY-2 byte ranges are exact', async () => {
    const all = readFileSync(file('Red Tide (2019)')), n = all.length
    for (const [range, from, to] of [['bytes=0-99', 0, 100], ['bytes=1000-1999', 1000, 2000], [`bytes=${n - 10}-`, n - 10, n], ['bytes=-50', n - 50, n], ['bytes=0-', 0, n]]) {
      const r = await api.get(url, { headers: { Range: range } })
      assert.equal(r.status, 206, range); assert.equal(r.headers.get('content-range'), `bytes ${from}-${to - 1}/${n}`); assert.ok(r.buf.equals(all.subarray(from, to)), range)
    }
  })
  test('PLAY-3 a range past the end is 416', async () => assert.equal((await api.get(url, { headers: { Range: 'bytes=99999999-' } })).status, 416))
  test('PLAY-4 HEAD gives the length only', async () => {
    const r = await api.call('HEAD', url)
    assert.deepEqual([r.status, +r.headers.get('content-length'), r.buf.length], [200, readFileSync(file('Red Tide (2019)')).length, 0])
  })
  test('PLAY-5 an unknown item is 404', async () => assert.equal((await api.get(`/Videos/${NOWHERE}/stream.mp4?static=true`)).status, 404))
  test('PLAY-7 clients can check whether the file changed', async () => {
    const seen = (await api.call('HEAD', url)).headers.get('last-modified'), stale = await api.get(url, { headers: { Range: 'bytes=0-9', 'If-Range': 'Mon, 01 Jan 2001 00:00:00 GMT' } })
    assert.equal(stale.status, 200); assert.ok(stale.buf.equals(readFileSync(file('Red Tide (2019)'))))
    assert.equal((await api.get(url, { headers: { 'If-Modified-Since': seen } })).status, 304)
  })
  test('PLAY-6 many viewers read one file at once', async () => {
    const long = await api.movie('Long Drift'), all = readFileSync(file('Long Drift (2010)')), size = 200000
    await Promise.all(Array.from({ length: 16 }, async (_, i) => {
      const from = i * size, r = await api.get(`/Videos/${long.Id}/stream.mp4?static=true`, { headers: { Range: `bytes=${from}-${from + size - 1}` } })
      assert.equal(r.status, 206); assert.ok(r.buf.equals(all.subarray(from, from + size)), `viewer ${i}`)
    }))
  })
  test('DIFF-1 films and subtitles without a token', async () => {
    const want = differs({ jellyfin: 200, peebee: 401 }), deep = await api.movie('Deep Trench')
    assert.equal((await api.get(url, { anonymous: true })).status, want)
    assert.equal((await api.get(`/Videos/${deep.Id}/${deep.Id}/Subtitles/2/0/Stream.vtt`, { anonymous: true })).status, want)
    assert.equal((await api.get(`${url}&ApiKey=${api.token}`, { anonymous: true })).status, 200)
  })
})

const HLS = { Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }
const BROWSER = { MaxStreamingBitrate: 8000000, DirectPlayProfiles: [{ Container: 'mp4', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac' }], TranscodingProfiles: [HLS], SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }] }
const pick = async (a, id, profile = BROWSER, extra = {}) => {
  const r = await a.post(`/Items/${id}/PlaybackInfo?userId=${a.userId}`, { DeviceProfile: profile, ...extra })
  assert.equal(r.status, 200); return { session: r.json.PlaySessionId, ...r.json.MediaSources[0] }
}
/// The addresses in a playlist, resolved against its own.
const lines = (text, base) => text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => { const u = new URL(l, base); return u.pathname + u.search })
async function open(a, address) {
  const master = await a.get(address); assert.equal(master.status, 200, master.text); assert.match(master.type, /mpegurl/i)
  const main = lines(master.text, server.url + address)[0], list = await a.get(main); assert.equal(list.status, 200)
  return { text: list.text, main, segments: lines(list.text, server.url + main), lengths: [...list.text.matchAll(/#EXTINF:([\d.]+)/g)].map(m => +m[1]) }
}
const segment = async (a, address) => { const r = await a.get(address); assert.equal(r.status, 200, address); assert.ok(r.buf.length > 0); return r.buf }
/// The numbers of the ffmpegs that the server has running.
const encoders = () => readdirSync('/proc').filter(p => { try { const [, name, rest] = /\((.*)\) (.*)/.exec(readFileSync(`/proc/${p}/stat`, 'utf8')); return name === 'ffmpeg' && !rest.startsWith('Z') && +rest.split(' ')[1] === server.proc.pid } catch { return false } })
const measure = (name, buf) => { const f = join(tmp, name); writeFileSync(f, buf); return probe(f) }

describe('choosing how to play', 60000, ({ test, before }) => {
  before(filled)
  test('APP-4730 preparing a playlist defers conversion until the first segment', async () => {
    const before = new Set(server.segmentFiles())
    const film = await api.movie('Long Drift')
    const source = await pick(api, film.Id, BROWSER, { IsPlayback: false, EnableDirectPlay: false, AllowVideoStreamCopy: false })
    const { segments } = await open(api, source.TranscodingUrl)
    await sleep(1000) // sleep: a premature conversion would have produced a segment
    assert.deepEqual(server.segmentFiles().filter(file => !before.has(file)), [])
    await segment(api, segments[segments.length >> 1])
  })
  test('APP-4730 only streams that copy picture and sound opt in to preloading', { skip: TARGET !== 'peebee' }, async () => {
    const film = await api.movie('Long Drift')
    for (const options of [{}, { AllowAudioStreamCopy: false }, { AllowVideoStreamCopy: false }]) {
      const source = await pick(api, film.Id, BROWSER, { IsPlayback: false, EnableDirectPlay: false, ...options })
      const { main } = await open(api, source.TranscodingUrl)
      assert.equal(new URL(main, server.url).searchParams.has('PeebeePreload'), !Object.keys(options).length)
    }
  })
  test('HLS-10 a prepared MP4 header starts the stream at the resume point', { skip: TARGET !== 'peebee' }, async () => {
    const profile = { ...BROWSER, TranscodingProfiles: [HLS, { ...HLS, Container: 'mp4', VideoCodec: 'h264,hevc', AudioCodec: 'aac,ac3,eac3' }] }
    const source = await pick(api, (await api.movie('Deep Trench')).Id, profile, { IsPlayback: false, StartTimeTicks: 100000000 })
    const { text, main, lengths } = await open(api, source.TranscodingUrl)
    const head = new URL(text.match(/#EXT-X-MAP:URI="([^"]+)"/)[1], server.url + main)
    const old = new Set(server.segmentFiles())
    await segment(api, head.pathname + head.search)
    const made = server.segmentFiles().filter(f => !old.has(f) && f.endsWith('.mp4'))
    let end = 0
    const n = lengths.findIndex(seconds => (end += seconds) > 10)
    assert.ok(made.some(f => f.endsWith(`/${n}.mp4`)))
    assert.ok(!made.some(f => f.endsWith('/0.mp4')))
  })
  test('PICK-1 a playable file is played directly', async () => {
    const s = await pick(api, (await api.movie('Red Tide')).Id)
    assert.deepEqual([s.SupportsDirectPlay, s.TranscodingUrl], [true, undefined]); assert.ok(s.session)
  })
  test('PICK-2 an unplayable file gets HLS', async () => {
    const s = await pick(api, (await api.movie('Deep Trench')).Id)
    assert.deepEqual([s.SupportsDirectPlay, s.SupportsTranscoding, s.TranscodingSubProtocol], [false, true, 'hls']); assert.match(s.TranscodingUrl, /\.m3u8/)
  })
  test('PICK-3 too high a bitrate is transcoded', async () => {
    const s = await pick(api, (await api.movie('Red Tide')).Id, { ...BROWSER, MaxStreamingBitrate: 20000 })
    assert.equal(s.SupportsDirectPlay, false); assert.ok(s.TranscodingUrl)
  })
  test('PICK-4 a device can insist on transcoding', async () => {
    const s = await pick(api, (await api.movie('Red Tide')).Id, BROWSER, { EnableDirectPlay: false, EnableDirectStream: false })
    assert.equal(s.SupportsDirectPlay, false); assert.ok(s.TranscodingUrl)
  })
  test('PICK-6 rules for a codec are kept', async () => {
    const rule = Value => ({ ...BROWSER, CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoLevel', Value, IsRequired: false }] }] })
    const id = (await api.movie('Red Tide')).Id
    assert.equal((await pick(api, id, rule('41'))).SupportsDirectPlay, true)
    const s = await pick(api, id, rule('10')); assert.equal(s.SupportsDirectPlay, false); assert.ok(s.TranscodingUrl)
  })
  test('PICK-7 a device that claims to take anything', async () => {
    const id = (await api.movie('Deep Trench')).Id, s = await pick(api, id, { ...BROWSER, MaxStreamingBitrate: 2147483647 })
    const { segments } = await open(api, s.TranscodingUrl); await segment(api, segments[0])
    for (const n of [2147483648, 9200000000000000000]) for (const body of [{ DeviceProfile: { ...BROWSER, MaxStreamingBitrate: n } }, { DeviceProfile: BROWSER, MaxStreamingBitrate: n }]) assert.equal((await api.post(`/Items/${id}/PlaybackInfo?userId=${api.userId}`, body)).status, 400, `${n}`)
    assert.equal((await api.get('/Users/Me')).status, 200)
  })
  test('PICK-5 a device that accepts nothing is told so', async () => {
    const s = await pick(api, (await api.movie('Deep Trench')).Id, { DirectPlayProfiles: [], TranscodingProfiles: [] })
    assert.deepEqual([s.SupportsDirectPlay, s.SupportsTranscoding], [false, false])
  })
})

describe('transcoding', 120000, ({ test, before }) => {
  let deep; before(async () => { await filled(); deep = await api.movie('Deep Trench') })
  test('HLS-1 the stream is H.264 and AAC for the whole film', async () => {
    const p = await open(api, (await pick(api, deep.Id)).TranscodingUrl), parts = []
    for (const s of p.segments) parts.push(await segment(api, s))
    const out = measure('all.ts', Buffer.concat(parts))
    assert.deepEqual(out.streams.map(s => s.codec_name).sort(), ['aac', 'h264'])
    assert.ok(Math.abs(+out.format.duration - 14) < 0.7, out.format.duration)
  })
  test('HLS-2 the playlist is complete from the start', async () => {
    const p = await open(api, (await pick(api, (await api.movie('Long Drift')).Id, BROWSER, { EnableDirectPlay: false, EnableDirectStream: false })).TranscodingUrl)
    assert.match(p.text, /#EXT-X-ENDLIST/); assert.equal(p.lengths.length, p.segments.length)
    const total = p.lengths.reduce((a, b) => a + b, 0); assert.ok(Math.abs(total - 400) < 0.5, `${total}`)
  })
  /// How far segment `i`, asked for before any other, is from its place in the film.
  const misplaced = async i => {
    const p = await open(api, (await pick(api, deep.Id)).TranscodingUrl), n = i < 0 ? p.segments.length + i : i
    const at = async k => +measure(`${k}.ts`, await segment(api, p.segments[k])).format.start_time
    const late = await at(n), first = await at(0)
    return Math.abs(late - first - p.lengths.slice(0, n).reduce((a, b) => a + b, 0))
  }
  test('HLS-3 a late segment can be asked for first', async () => { const off = await misplaced(-2); assert.ok(off < 0.3, `${off} s out of place`) })
  test('DIFF-5 seeking straight to the last segment', async () => assert.equal((await misplaced(-1)) < 0.3, differs({ jellyfin: false, peebee: true })))
  test('HLS-4 two viewers do not disturb each other', async () => {
    const a = await api.as('hls-4a'), b = await api.as('hls-4b')
    const [pa, pb] = [await open(a, (await pick(a, deep.Id)).TranscodingUrl), await open(b, (await pick(b, deep.Id)).TranscodingUrl)]
    const one = await segment(a, pa.segments[0]), later = pb.lengths.findIndex((_, i) => pb.lengths.slice(0, i).reduce((x, y) => x + y, 0) >= 8.9), two = await segment(b, pb.segments[later])
    const [ta, tb] = [measure('a.ts', one), measure('b.ts', two)].map(m => +m.format.start_time)
    assert.ok(tb - ta > 5, `${ta} and ${tb}`)
    await segment(a, pa.segments[1]); await segment(b, pb.segments[later + 1])
  })
  /// Ends a stream, so that the next test doesn't take its files for its own.
  const end = session => api.call('DELETE', `/Videos/ActiveEncodings?deviceId=${api.device}&playSessionId=${session}`)
  test('DIFF-1970 a jump waits for a short piece only', async () => {
    const p = await pick(api, deep.Id), { lengths } = await open(api, p.TranscodingUrl), longest = Math.max(...lengths); await end(p.session)
    assert.equal(Math.round(longest), differs({ jellyfin: 3, peebee: 1 }), `${longest}`)
  })
  test('DIFF-3491 back to where a conversion broke off', async () => {
    const old = new Set(server.segmentFiles()), p = await pick(api, (await api.movie('Long Drift')).Id, BROWSER, { EnableDirectPlay: false, EnableDirectStream: false, AllowVideoStreamCopy: false }), { segments } = await open(api, p.TranscodingUrl), half = segments.length >> 1
    const written = () => server.segmentFiles().filter(f => !old.has(f)).map(f => +f.split('/').at(-1).replace(/^[0-9a-f]{32}/, '').match(/\d+/)[0]).filter(n => n >= half)
    try {
      await segment(api, segments[half]); await segment(api, segments[1]); const last = Math.max(half, ...written())
      // Jellyfin gives it once the new conversion has come as far, so in a longer film much later still.
      const t = performance.now(); await segment(api, segments[last]); const ms = Math.round(performance.now() - t); assert.equal(ms < 1000, differs({ jellyfin: false, peebee: true }), `piece ${last} of ${segments.length}, from ${half}: ${ms} ms`)
    } finally { await end(p.session) }
  })
  test('DIFF-1971 a playlist comes compressed to those who take it', async () => {
    const p = await pick(api, deep.Id), at = (await open(api, p.TranscodingUrl)).main, ask = how => api.get(at, { headers: { 'Accept-Encoding': how } })
    const small = await ask('gzip'), plain = await ask('identity'); await end(p.session)
    assert.deepEqual([small.headers.get('content-encoding'), plain.headers.get('content-encoding')], [differs({ jellyfin: null, peebee: 'gzip' }), null]); assert.match(plain.text, /#EXT-X-ENDLIST/); assert.equal(small.text, plain.text)
  })
  test('HLS-5 stopping clears the temporary files', async () => {
    const a = await api.as('hls-5'), s = await pick(a, deep.Id), p = await open(a, s.TranscodingUrl)
    // Only its own: a stream from the test before may still be writing.
    const stream = f => f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : f.replace(/-?\d*\.\w+$/, ''), others = new Set(server.segmentFiles().map(stream)), mine = () => server.segmentFiles().filter(f => !others.has(stream(f))).length
    await a.report('', deep.Id, 0, s.session); await segment(a, p.segments[0])
    assert.ok(mine() > 0, 'transcoding should have written files')
    await a.report('/Stopped', deep.Id, 3, s.session)
    await a.call('DELETE', `/Videos/ActiveEncodings?deviceId=hls-5&playSessionId=${s.session}`)
    await until('the files to go', () => mine() === 0, 15000)
  })
  test('HLS-3230 the old rate is given up when the new one begins', { skip: TARGET !== 'peebee' }, () => talking(api, async () => {
    const a = await api.as('hls-3230'), s = await pick(a, deep.Id), p = await open(a, s.TranscodingUrl), others = new Set(encoders()), mine = () => encoders().filter(e => !others.has(e)).length
    const at = (n, rate, more = '') => { const u = new URL(p.segments[n], 'http://x'); u.searchParams.set('VideoBitrate', rate); return u.pathname + u.search + more }
    await segment(a, at(0, 900000)); assert.equal(mine(), 1); await segment(a, at(1, 300000, '&Follows=1&Joined=1')); await segment(a, at(2, 600000, '&Follows=1&Joined=1')); assert.equal(mine(), 1)
    await a.call('DELETE', `/Videos/ActiveEncodings?deviceId=hls-3230&playSessionId=${s.session}`)
  }))
  test('PROTO-3230 only our own apps hear that the quality may follow the line, and only when our protocol is on', { skip: TARGET !== 'peebee' }, async () => {
    const a = await api.as('proto-3230'), asks = async (client, film = deep) => (await a.post(`/Items/${film.Id}/PlaybackInfo?userId=${a.userId}`, { MaxStreamingBitrate: 1000000, DeviceProfile: { ...BROWSER, DirectPlayProfiles: [] }, EnableDirectPlay: false, AllowVideoStreamCopy: false }, { headers: { Authorization: `MediaBrowser Client="${client}", Device="node", DeviceId="${a.device}", Version="1", Token="${a.token}"` } })).json
    // Off, the old rate keeps going. Count before the other playback questions fill the encoder slots,
    // and use a long film so the first encoder cannot finish while the second one starts.
    const off = await asks('Peebee', await api.movie('Long Drift')), p = await open(a, off.MediaSources[0].TranscodingUrl)
    const others = new Set(encoders()), mine = () => encoders().filter(e => !others.has(e))
    const at = (n, rate) => p.segments[n].replace(/VideoBitrate=\d+/, `VideoBitrate=${rate}`) + '&Follows=1&Joined=1'
    await segment(a, at(0, 900000))
    const first = mine(); assert.equal(first.length, 1)
    await segment(a, at(1, 300000))
    const both = mine(); assert.equal(both.length, 2); assert.ok(both.includes(first[0]))
    await a.call('DELETE', `/Videos/ActiveEncodings?deviceId=proto-3230&playSessionId=${off.PlaySessionId}`)

    const url = async client => (await asks(client)).MediaSources[0].TranscodingUrl
    const tells = async client => /[?&]Follows=1(&|$)/.test(await url(client)), all = async () => [await tells('Peebee'), await tells('Peebee Web'), await tells('Jellyfin Web')]
    assert.deepEqual(await all(), [false, false, false]); await talking(api, async () => {
      assert.deepEqual(await all(), [true, true, false]); const p = await open(a, await url('Peebee')); assert.ok(p.segments.every(s => s.includes('&Follows=1')), 'each piece says it too')
    })
  })
  test('HLS-6 the playlist needs a sign-in', async () => {
    assert.equal((await api.get(`/Videos/${deep.Id}/main.m3u8?MediaSourceId=${deep.Id}&PlaySessionId=x`, { anonymous: true })).status, 401)
  })
  test('HLS-7 a picture that fits is copied', async () => {
    const long = await api.movie('Long Drift'), p = await open(api, (await pick(api, long.Id, { ...BROWSER, DirectPlayProfiles: [] })).TranscodingUrl)
    const look = f => { const { profile, level, bits_per_raw_sample } = f.streams.find(s => s.codec_type === 'video'); return { profile, level, bits_per_raw_sample } }
    assert.deepEqual(look(measure('copied.ts', await segment(api, p.segments[1]))), look(probe(file('Long Drift (2010)'))))
  })
  test('HLS-8 pieces in any order are the same film', async () => {
    const p = await open(api, (await pick(api, deep.Id)).TranscodingUrl), parts = [], n = p.segments.length
    for (const i of [...Array(n).keys()].sort((a, b) => (a * 3) % n - (b * 3) % n || b - a)) parts[i] = await segment(api, p.segments[i])
    const f = join(tmp, 'any.ts'); writeFileSync(f, Buffer.concat(parts))
    const pictures = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'json', f])).streams[0].nb_read_frames
    assert.ok(Math.abs(pictures - 14 * 24) <= 2, `${pictures} pictures`)
  })
  test('HLS-12 IMG-15 DIFF-766 DIFF-779 HDR films on ordinary screens', async t => {
    // Greys of 0, 20, 100, 400 and 1,000 nits, then a strong red, green and blue.
    const dir = mkdtempSync(join(tmp, 'light-')), raw = join(tmp, 'light.yuv'), colours = [0, 20, 100, 400, 1000].map(n => [n, n, n]).concat([[300, 30, 30], [30, 300, 30], [30, 30, 300]])
    for (const [name, kind, transfer] of [['Bright (2001)', 'pq', 'smpte2084'], ['Broadcast (2002)', 'hlg', 'arib-std-b67']]) {
      writeFileSync(raw, lights(kind, 640, 64, colours)); mkdirSync(join(dir, name))
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-stream_loop', '-1', '-f', 'rawvideo', '-pix_fmt', 'yuv420p10le', '-s', '640x64', '-r', '24', '-i', raw, '-f', 'lavfi', '-i', 'sine', '-t', '12', '-c:v', 'libx265', '-preset', 'ultrafast', '-crf', '10', '-x265-params', `log-level=error:colorprim=bt2020:transfer=${transfer}:colormatrix=bt2020nc`, '-color_primaries', 'bt2020', '-color_trc', transfer, '-colorspace', 'bt2020nc', '-c:a', 'aac', join(dir, name, `${name}.mkv`)])
    }
    assert.equal((await api.post('/Library/VirtualFolders?name=Light&collectionType=movies&refreshLibrary=false', { LibraryOptions: { EnableTrickplayImageExtraction: true, PathInfos: [{ Path: dir }], TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: ['Screen Grabber'] }] } })).status, 204)
    t.after(async () => { await api.del('/Library/VirtualFolders?name=Light') })
    const find = async n => (await api.movies()).Items.find(i => plain(i.Name) === n && i.RunTimeTicks > 0); await scan(api, 'the HDR films', async () => await find('Bright') && await find('Broadcast'))
    if (TARGET === 'jellyfin') { await api.post(`/ScheduledTasks/Running/${(await api.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshTrickplayImages').Id}`); await until('the previews', async () => { for (const n of ['Bright', 'Broadcast']) if (!Object.keys((await api.item((await find(n)).Id)).Trickplay).length) return false; return true }) }
    for (const [name, type] of [['Bright', 'HDR10'], ['Broadcast', 'HLG']]) {
      const { Id } = await find(name), from = async (at, crop) => { const r = await api.get(at), f = join(tmp, 'light.jpg'); assert.equal(r.status, 200, at); writeFileSync(f, r.buf); return bars(f, 8, crop) }
      // Bars of a small picture run into each other a little, so only the greys are looked at there.
      const poster = await from(`/Items/${Id}/Images/Primary`), sheet = await from(`/Videos/${Id}/Trickplay/320/0.jpg`, 'crop=320:32:0:0,')
      assert.ok(poster[3][0] > 195 && poster[4][0] > 225 && poster[5][0] - poster[5][1] > 100, `${name}: ${poster}`); if (TARGET === 'jellyfin') { if (type === 'HDR10') assert.ok(sheet[4][0] < 205, `${sheet}`) } else for (const [n, low, high] of [[1, 76, 100], [2, 168, 196], [3, 236, 255], [4, 248, 255]]) assert.ok(sheet[n].every(c => c >= low && c <= high), `${name}: ${sheet}`)
      const m = await pick(api, Id), v = m.MediaStreams.find(t => t.Type === 'Video'); assert.deepEqual([v.VideoRange, v.VideoRangeType], ['HDR', type])
      const f = join(tmp, 'light.ts'), p = await open(api, m.TranscodingUrl); writeFileSync(f, await segment(api, p.segments[0])); const s = probe(f).streams.find(x => x.codec_type === 'video'); assert.deepEqual([s.color_transfer, s.color_primaries, s.color_space, s.pix_fmt], ['bt709', 'bt709', 'bt709', 'yuv420p'])
      const [black, dark, middle, light, white, red, green, blue] = bars(f, 8), grey = (got, low, high) => assert.ok(got.every(c => c >= low && c <= high), `${name}: ${got} is not from ${low} to ${high}`); grey(black, 0, 4)
      if (TARGET === 'jellyfin') { if (type === 'HDR10') { grey(middle, 120, 140); grey(white, 180, 205) } assert.ok(Math.max(...red) - Math.min(...red) < 115, `${red}`); continue }
      grey(dark, 78, 98); grey(middle, 170, 194); grey(light, 238, 254); grey(white, 250, 255)
      for (const [n, c] of [red, green, blue].entries()) assert.ok(c[n] > 220 && c.every((x, i) => i === n || x < 140), `${name}: ${c}`)
    }
  })
  test('PLAY-3490 DIFF-3490 where to begin reading a recording', async () => {
    const root = join(tmp, 'keys'), path = (n, end) => join(root, n, `${n}.${end}`), ff = (to, ...how) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=10:d=40', '-f', 'lavfi', '-i', 'sine=300:d=40', '-pix_fmt', 'yuv420p', '-c:a', 'mp2', ...how, to])
    const films = [['Closed (2001)', 'ts', '-c:v', 'libx264', '-preset', 'veryfast', '-g', '47', '-force_key_frames', '7.3,7.9,31'], ['Broadcast (2002)', 'ts', '-c:v', 'libx264', '-preset', 'veryfast', '-x264-params', 'open-gop=1:keyint=30:bframes=3', '-output_ts_offset', '95430'],
      ['Older (2003)', 'ts', '-c:v', 'mpeg2video', '-bf', '2', '-g', '25'], ['Newer (2004)', 'ts', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:keyint=30:open-gop=1'], ['Camera (2005)', 'm2ts', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-f', 'mpegts', '-mpegts_m2ts_mode', '1']]
    for (const [n, end, ...how] of films) { mkdirSync(join(root, n), { recursive: true }); ff(path(n, end), ...how) }
    // What ffprobe takes for a keyframe: when it is shown, and where it begins.
    const truth = f => { const { format, packets } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,pos,flags:format=start_time', '-of', 'json', f])); return packets.filter(p => p.flags[0] === 'K').map(p => [Math.round((p.pts_time - format.start_time) * 1e6), +p.pos]) }
    assert.equal((await addLibrary(api, 'Keys', 'movies', root)).status, 204)
    try {
      const find = async n => (await api.movies()).Items.find(i => plain(i.Name) === plain(n) && i.RunTimeTicks > 0); await scan(api, 'the recordings', async () => (await Promise.all(films.map(f => find(f[0])))).every(Boolean))
      const ask = (id, at) => api.get(`/Peebee/Videos/${id}/Key?at=${at}`)
      if (TARGET === 'jellyfin') { for (const [n] of films) assert.equal((await ask((await find(n)).Id, 0)).status, 404); return }
      const check = async (id, f, times) => { const keys = truth(f); assert.ok(keys.length > 5); for (const at of times ?? [0, 1, ...keys.flatMap(([t]) => [t - 2, t + 2, t + 1500000]), 9e12]) {
        const r = await ask(id, Math.max(at, 0)), n = Math.max(keys.findLastIndex(k => k[0] <= at + 1), 0), [k, after] = [keys[n], keys[n + 1]], near = (a, b) => a === b || Math.abs(a - b) < 2; assert.equal(r.status, 200, `${f} at ${at}`)
        assert.ok(near(r.json.Time, k[0]) && r.json.Byte === k[1] && near(r.json.Next, after?.[0]), `${f} at ${at}: ${r.text}, not ${k} and ${after}`) } }
      for (const [n, end] of films) await check((await find(n)).Id, path(n, end))
      const { Id } = await find('Closed (2001)'), f = path('Closed (2001)', 'ts'), whole = readFileSync(f), stamp = async () => [(await ask(Id, 9e6)).headers.get('last-modified'), (await api.get(`/Videos/${Id}/stream?static=true`)).headers.get('last-modified')]
      assert.equal(...await stamp()); for (const at of ['', 'x', '-1', '1.5']) assert.equal((await ask(Id, at)).status, 400)
      assert.deepEqual([(await ask(NOWHERE, 0)).status, (await ask((await api.movie('Red Tide')).Id, 0)).status, (await api.get(`/Peebee/Videos/${Id}/Key?at=0`, { anonymous: true })).status], [404, 404, 401])
      // Still being recorded, and then another film in its place, each before a scan has seen it.
      writeFileSync(f, whole.subarray(0, 188 * Math.floor(whole.length / 376))); await check(Id, f); ff(f, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '35'); await check(Id, f); assert.equal(...await stamp())
      // Its end is before its start.
      const half = 188 * Math.floor(whole.length / 376); writeFileSync(f, Buffer.concat([whole.subarray(half), whole.subarray(0, half)])); assert.equal((await ask(Id, 9e12)).status, 404)
      // Damaged at its end, all of it, and gone.
      writeFileSync(f, Buffer.concat([whole, Buffer.alloc(9999, 7)])); assert.ok([200, 404].includes((await ask(Id, 9e6)).status)); writeFileSync(f, Buffer.alloc(3000000, 71)); assert.equal((await ask(Id, 9e6)).status, 404); rmSync(f); assert.equal((await ask(Id, 9e6)).status, 404)
    } finally { await api.del('/Library/VirtualFolders?name=Keys') }
  })
  test('HLS-13 HLS-1191 HLS-1192 DIFF-1190 DIFF-1192 DIFF-1972 the right picture without an index, one in halves, and one with wide dots', async () => {
    // Black, and white from the 14th second on, with a keyframe every 5 s. So the piece that starts at 12 s begins black,
    // unless it begins with the keyframe at 15 s. The AVI has pictures that lean on later ones.
    const root = join(tmp, 'no-index'), make = (name, ending, ...how) => { mkdirSync(join(root, name), { recursive: true }); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', "color=black:s=64x64:r=10:d=20,drawbox=color=white:t=fill:enable='gte(t,14)'", '-f', 'lavfi', '-i', 'sine=300:d=20', '-g', '50', ...how, '-shortest', join(root, name, `${name}.${ending}`)]) }
    make('Recorded (2001)', 'ts', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac'); make('Ripped (2002)', 'avi', '-c:v', 'mpeg4', '-bf', '2', '-vtag', 'XVID', '-c:a', 'libmp3lame')
    // As television sends it: 50 moments a second in 25 pictures, with a bar that moves in between.
    mkdirSync(join(root, 'Televised (2003)')); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', "color=black:s=64x64:r=50:d=4,geq=lum='if(lt(mod(X+N*5\\,64)\\,20)\\,235\\,16)':cb=128:cr=128", '-vf', 'interlace', '-c:v', 'libx264', '-preset', 'ultrafast', '-flags', '+ildct+ilme', '-x264opts', 'tff=1', '-pix_fmt', 'yuv420p', join(root, 'Televised (2003)/Televised (2003).mkv')])
    // As on a DVD: 16 by 9 in fewer dots, which are wider than they are high.
    mkdirSync(join(root, 'Disc shape (2004)')); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:s=90x72:r=10:d=3,setsar=64/45', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(root, 'Disc shape (2004)/Disc shape (2004).mkv')])
    assert.equal((await addLibrary(api, 'No index', 'movies', root)).status, 204)
    try {
      const find = async n => (await api.movies()).Items.find(i => plain(i.Name) === n && i.RunTimeTicks > 0); await scan(api, 'the films', async () => await find('Recorded') && await find('Ripped') && await find('Televised') && await find('Disc shape'))
      const rule = { ...BROWSER, DirectPlayProfiles: [{ Container: 'mkv', Type: 'Video', VideoCodec: 'h264' }], CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'NotEquals', Property: 'IsInterlaced', Value: 'true', IsRequired: false }] }] }, laced = await pick(api, (await find('Televised')).Id, rule), g = join(tmp, 'halves.ts')
      assert.deepEqual([laced.SupportsDirectPlay, laced.MediaStreams[0].IsInterlaced], [false, true]); writeFileSync(g, await segment(api, (await open(api, laced.TranscodingUrl)).segments[0]))
      // A ragged edge is a dot unlike those above and below it, which are alike.
      const dots = execFileSync('ffmpeg', ['-v', 'quiet', '-i', g, '-frames:v', '10', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']), far = (a, b) => Math.abs(dots[a] - dots[b]) > 60
      assert.equal(dots.length, 40960); assert.ok([...dots.keys()].filter(i => i % 4096 > 640 && i % 4096 < 3456 && far(i, i - 64) && far(i, i + 64) && !far(i - 64, i + 64)).length < 50)
      const square = { ...rule, CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: [{ Condition: 'NotEquals', Property: 'IsAnamorphic', Value: 'true', IsRequired: false }] }] }, wide = await pick(api, (await find('Disc shape')).Id, square), { Width, AspectRatio, IsAnamorphic } = wide.MediaStreams[0]
      assert.deepEqual([wide.SupportsDirectPlay, Width, AspectRatio, IsAnamorphic], [false, 90, '16:9', true]); writeFileSync(g, await segment(api, (await open(api, wide.TranscodingUrl)).segments[0]))
      const { width, height, sample_aspect_ratio } = probe(g).streams.find(s => s.codec_type === 'video'); assert.deepEqual([width, height, sample_aspect_ratio], differs({ jellyfin: [90, 72, '64:45'], peebee: [128, 72, '1:1'] }))
      for (const [name, wants, right] of [['Recorded', 12, differs({ jellyfin: false, peebee: true })], ['Ripped', 0, true]]) {
        const p = await open(api, (await pick(api, (await find(name)).Id, { ...BROWSER, DirectPlayProfiles: [] }, { EnableDirectPlay: false, EnableDirectStream: false, AllowVideoStreamCopy: false })).TranscodingUrl); let from = 0, i = 0
        while (from + p.lengths[i] <= wants) from += p.lengths[i++]
        const f = join(tmp, 'first.ts'); writeFileSync(f, await segment(api, p.segments[i]))
        const light = [...execFileSync('ffmpeg', ['-v', 'quiet', '-i', f, '-fps_mode', 'passthrough', '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])]
        assert.equal(light.length >= p.lengths[i] * 10 - 2 && light.slice(0, 15).every(x => x < 40), right, `${name} from ${from} s: ${light}`)
      }
      // The film's own keyframes are 5 s apart. The last piece is asked for first, as after a jump, so two ffmpegs make them.
      for (const [GoesByPieceTimes, apart] of [[true, [5, 5, 5]], [false, differs({ jellyfin: [5, 5, 5], peebee: Array(19).fill(1) })]]) {
        const p = await open(api, (await pick(api, (await find('Recorded')).Id, { ...BROWSER, DirectPlayProfiles: [], GoesByPieceTimes }, { EnableDirectPlay: false, EnableDirectStream: false })).TranscodingUrl), keys = []; let count = 0
        for (const s of [...p.segments].reverse()) { const f = join(tmp, 'keys.ts'); writeFileSync(f, await segment(api, s)); for (const l of execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', f]).toString().trim().split('\n')) { count++; if (l.includes('K')) keys.push(parseFloat(l)) } }
        const once = [...new Set(keys)].sort((a, b) => a - b); assert.deepEqual(once.slice(1).map((k, i) => Math.round(k - once[i])), apart, `${GoesByPieceTimes}: ${once}`)
        // Jellyfin's pieces have some pictures twice.
        assert.ok(differs({ jellyfin: count >= 200, peebee: count === 200 }), `${count} pictures`)
      }
    } finally { await api.del('/Library/VirtualFolders?name=No%20index') }
  })
  test('DIFF-4 a segment past the end', async () => {
    const p = await open(api, (await pick(api, deep.Id)).TranscodingUrl)
    const past = p.segments[0].replace(/\/0\.ts/, '/99.ts'); assert.notEqual(past, p.segments[0])
    assert.equal((await api.get(past)).status, differs({ jellyfin: 200, peebee: 404 }))
  })
})

describe('films whose length is wrong', 60000, ({ test, before, after }) => {
  const root = join(tmp, 'lengths'), films = {}
  before(async () => {
    await filled(); const at = n => { const d = join(root, `${n} (2003)`); mkdirSync(d, { recursive: true }); return join(d, `${n} (2003).mkv`) }, ff = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a])
    ff('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=20', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-c:a', 'aac', at('Whole'))
    ff('-i', at('Whole'), '-c', 'copy', '-output_ts_offset', '5', at('Late'))
    // Written as mkvmerge does it: the clock starts at 5 s, and the header says how long it plays.
    const b = readFileSync(at('Late')), name = b.indexOf(Buffer.from([0x4d, 0x80])), length = b.indexOf(Buffer.from([0x44, 0x89, 0x88])) + 3; b.write('libebml', name + 3); b.writeDoubleBE(20000, length); writeFileSync(at('Honest'), b)
    // A download that broke off.
    const w = readFileSync(at('Whole')); writeFileSync(at('Broken'), w.subarray(0, Math.floor(w.length * 0.45)))
    assert.equal((await addLibrary(api, 'Lengths', 'movies', root)).status, 204); const find = async () => (await api.movies('fields=Path')).Items.filter(i => i.Path.startsWith(root) && i.RunTimeTicks > 0)
    await scan(api, 'the films', async () => (await find()).length === 4); for (const i of await find()) films[plain(i.Name)] = i
  })
  after(() => api.del('/Library/VirtualFolders?name=Lengths'))
  test('DIFF-2020 a clock that starts late', () => {
    const s = n => films[n].RunTimeTicks / 1e7; for (const n of ['Whole', 'Honest', 'Broken']) assert.ok(Math.abs(s(n) - 20) < 0.2, `${n}: ${s(n)}`); assert.ok(Math.abs(s('Late') - (TARGET === 'jellyfin' ? 25 : 20)) < 0.2, `${s('Late')}`)
  })
  test('DIFF-2021 a film that breaks off ends there', async () => {
    const stream = async (name, turn = l => l) => {
      const session = `${name}${Math.random()}`.replace('.', ''), { Id } = films[name], list = await api.get(`/Videos/${Id}/main.m3u8?mediaSourceId=${Id}&deviceId=${session}&playSessionId=${session}&videoCodec=h264&audioCodec=aac&videoBitRate=400000&maxHeight=120&allowVideoStreamCopy=false&segmentContainer=ts&ApiKey=${api.token}`); assert.equal(list.status, 200)
      const all = list.text.split('\n').filter(l => l && !l.startsWith('#')), got = []; for (const l of turn(all)) { const r = await api.get(l.startsWith('/') ? l : `/videos/${Id}/${l}`); got.push({ status: r.status, buf: r.buf }) } return got
    }
    const pictures = (name, bufs) => { const f = join(tmp, `${name}.ts`); writeFileSync(f, Buffer.concat(bufs)); return +JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_streams', '-of', 'json', f])).streams[0].nb_read_packets }
    const all = await stream('Broken'), nothing = all.filter(p => !p.buf.length).length; assert.ok(all.every(p => p.status === 200), all.map(p => p.status).join())
    if (TARGET === 'jellyfin') return assert.ok(nothing > 1)
    assert.equal(nothing, 0)
    // What was there is there, and what comes after is next to nothing.
    const n = pictures('broken', all.map(p => p.buf)); assert.ok(n > 24 * 7 && n < 24 * 10, `${n} pictures`); assert.ok(all.slice(-2).every(p => p.buf.length < 5000))
    // Someone jumps past the end first, and then back.
    const back = await stream('Broken', l => [l.at(-1), l[0], l.at(-2), l[1]]); assert.ok(back.every(p => p.status === 200)); assert.ok(pictures('first', [back[1].buf]) > 20); assert.equal(pictures('past', [back[0].buf]), 1)
    assert.ok((await stream('Late')).every(p => p.status === 200 && p.buf.length > 5000))
  })
})

describe('newer pictures', 120000, ({ test, before, after }) => {
  const root = join(tmp, 'newer'), films = {}, sounds = 'aac,ac3,eac3,opus'
  const ts = { Type: 'Video', Container: 'ts', Protocol: 'hls', VideoCodec: 'h264', AudioCodec: 'aac', MaxAudioChannels: '2' }, mp4 = { ...ts, Container: 'mp4', VideoCodec: 'av1,hevc,vp9,h264', AudioCodec: sounds }
  const device = (transcode, direct = [], rules = []) => ({ DirectPlayProfiles: direct, TranscodingProfiles: transcode, CodecProfiles: rules })
  before(async () => {
    await filled()
    const make = (name, ...how) => { const d = join(root, `${name} (2024)`); mkdirSync(d, { recursive: true }); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=20', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-g', '48', ...how, join(d, `${name} (2024).mkv`)], { stdio: 'ignore' }) }
    make('Aurora', '-c:v', 'libsvtav1', '-preset', '12', '-pix_fmt', 'yuv420p10le', '-c:a', 'libopus')
    make('Heron', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:keyint=48:hdr10=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc', '-pix_fmt', 'yuv420p10le', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-c:a', 'eac3')
    for (const [name, tag] of [['Auk', 'hev1'], ['Swift', 'hvc1'], ['Plover', 'dvh1']]) {
      const dir = join(root, name + ' (2024)')
      mkdirSync(dir, { recursive: true })
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', join(root, 'Heron (2024)/Heron (2024).mkv'), '-c', 'copy', '-tag:v', tag, '-strict', 'unofficial', '-movflags', '+faststart+write_colr', join(dir, name + ' (2024).mp4')])
    }
    // Some versions of SVT-AV1 drop the colour tags. Write BT.2020 and HLG into the AV1 header too.
    make('Egret', '-c:v', 'libsvtav1', '-preset', '12', '-s', '3840x2160', '-t', '2', '-pix_fmt', 'yuv420p10le', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', '-bsf:v', 'av1_metadata=color_primaries=9:transfer_characteristics=18:matrix_coefficients=9', '-c:a', 'libopus')
    make('Vireo', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus')
    assert.equal((await addLibrary(api, 'Newer', 'movies', root)).status, 204)
    const find = async () => (await api.movies('fields=Path')).Items.filter(i => i.Path.startsWith(root) && i.RunTimeTicks > 0)
    await scan(api, 'the newer films', async () => (await find()).length === 7); for (const i of await find()) films[plain(i.Name)] = i.Id
  })
  after(() => api.del('/Library/VirtualFolders?name=Newer'))
  const source = async (name, profile, more = {}) => (await api.post(`/Items/${films[name]}/PlaybackInfo`, { DeviceProfile: profile, ...more })).json.MediaSources[0]
  /// The addresses in a stream, and what its lists say.
  const follow = async url => {
    const near = url.slice(0, url.lastIndexOf('/') + 1), at = l => l.startsWith('/') ? l : near + l, lines = t => t.split('\n').filter(l => l && !l.startsWith('#')).map(at)
    const master = await api.get(url), list = await api.get(lines(master.text)[0]); assert.equal(list.status, 200)
    return { master: master.text, list: list.text, head: list.text.includes('#EXT-X-MAP') ? at(list.text.match(/#EXT-X-MAP:URI="([^"]+)"/)[1]) : undefined, pieces: lines(list.text), lengths: [...list.text.matchAll(/#EXTINF:([\d.]+)/g)].map(m => +m[1]) }
  }
  const load = async (...at) => { const all = []; for (const a of at) { const r = await api.get(a); assert.equal(r.status, 200, a.split('?')[0]); all.push(r) } return all }
  const look = (name, all) => { const f = join(tmp, name); writeFileSync(f, Buffer.concat(all.map(r => r.buf))); return JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_packets', '-show_streams', '-show_format', '-of', 'json', f])) }
  test('PICK-8 AV1 is played as it is by a device that takes it', async () => {
    const direct = [{ Type: 'Video', Container: 'mkv', VideoCodec: 'av1', AudioCodec: 'opus' }]
    assert.equal((await source('Aurora', device([ts], direct))).SupportsDirectPlay, true)
    // One rule of the device's is enough to change that.
    assert.equal((await source('Aurora', device([ts], direct, [{ Type: 'Video', Codec: 'av1', Conditions: [{ Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: true }] }]))).SupportsDirectPlay, false)
  })
  const repacked = (name, codec, tag, sound, words) => async () => {
    // Wherever the device lists it.
    const s = await follow((await source(name, device([ts, mp4]))).TranscodingUrl), [head, ...pieces] = await load(s.head, ...s.pieces), out = look(`${name}.mp4`, [head, ...pieces])
    assert.match(head.type, /video\/mp4/); assert.match(pieces[0].type, /video\/mp4/); assert.match(s.list, /#EXT-X-VERSION:7/)
    const [v, a] = ['video', 'audio'].map(k => out.streams.find(t => t.codec_type === k)); assert.deepEqual([v.codec_name, v.codec_tag_string, a.codec_name], [codec, tag, sound])
    assert.equal(+v.nb_read_packets, 480, 'every picture, once'); assert.ok(Math.abs(+v.start_time - +a.start_time) < 0.03, `${v.start_time} and ${a.start_time}`)
    if (codec !== 'av1') assert.match(s.master, words)
    assert.match(s.master, codec === 'hevc' ? /VIDEO-RANGE=PQ/ : /VIDEO-RANGE=SDR/)
  }
  test('HLS-9 av1 is repacked, not encoded', repacked('Aurora', 'av1', 'av01', 'opus'))
  test('HLS-9 hevc is repacked, not encoded', repacked('Heron', 'hevc', 'hvc1', 'eac3', /hvc1\.2\.4\.L\d+\.B0,ec-3/))
  test('HLS-9 a device that plays hvc1 gets hev1 repackaged', async () => {
    const direct = [{ Type: 'Video', Container: 'mp4', VideoCodec: 'hevc', AudioCodec: 'eac3' }]
    const conditions = [{ Condition: 'NotEquals', Property: 'VideoCodecTag', Value: 'hev1', IsRequired: true }]
    const profile = device([ts, mp4], direct, [{ Type: 'Video', Codec: 'hevc', Container: 'mp4,m4v,mov', Conditions: conditions }])
    assert.equal((await source('Swift', profile)).SupportsDirectPlay, true)
    assert.equal((await source('Plover', profile)).SupportsDirectPlay, true)
    const film = await source('Auk', profile)
    assert.equal(film.SupportsDirectPlay, false)
    const s = await follow(film.TranscodingUrl), out = look('auk.mp4', await load(s.head, s.pieces[0]))
    const v = out.streams.find(t => t.codec_type === 'video')
    assert.deepEqual([v.codec_name, v.codec_tag_string, v.color_transfer], ['hevc', 'hvc1', 'smpte2084'])
  })
  test('HLS-9 vp9 is repacked, not encoded', repacked('Vireo', 'vp9', 'vp09', 'opus', /vp09\.00\.\d\d\.08,opus/i))
  test('HLS-9 a 4K film in HDR is repacked', async () => {
    const s = await follow((await source('Egret', device([ts, mp4]))).TranscodingUrl), v = look('egret.mp4', await load(s.head, ...s.pieces)).streams.find(t => t.codec_type === 'video')
    assert.match(s.master, /VIDEO-RANGE=HLG/); assert.match(s.master, /RESOLUTION=3840x2160/); assert.match(s.master, /av01\.0\.(0[89]|1\d)M\.10/)
    assert.deepEqual([v.codec_name, v.width, v.color_transfer, +v.nb_read_packets], ['av1', 3840, 'arib-std-b67', 48])
  })
  test('HLS-10 a late piece of a repacked film can be asked for first', async () => {
    const late = await follow((await source('Aurora', device([mp4]))).TranscodingUrl), n = late.pieces.length - 2, there = look('late.mp4', await load(late.head, late.pieces[n]))
    const early = await follow((await source('Aurora', device([mp4]))).TranscodingUrl), first = look('first.mp4', await load(early.head, early.pieces[0]))
    const start = o => +o.streams.find(t => t.codec_type === 'video').start_time, off = start(there) - start(first) - late.lengths.slice(0, n).reduce((x, y) => x + y, 0)
    assert.ok(Math.abs(off) < 0.1, `${off} s out of place`)
  })
  test('HLS-10 no picture of a repacked film is early or late', async () => {
    // Here some pictures are shown before the keyframe that they come after.
    const s = await follow((await source('Heron', device([mp4]))).TranscodingUrl), f = join(tmp, 'order.mp4'); writeFileSync(f, Buffer.concat((await load(s.head, ...s.pieces)).map(r => r.buf)))
    const times = kind => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', kind, '-show_entries', 'packet=pts_time', '-of', 'json', f])).packets.map(p => +p.pts_time).sort((a, b) => a - b), v = times('v'), a = times('a')
    assert.equal(v.length, 480); assert.deepEqual(v.map((t, i) => [i, t - v[0] - i / 24]).filter(([, off]) => Math.abs(off) > 0.01), []); assert.ok(Math.abs(v[0] - a[0]) < 0.03)
  })
  test('DIFF-1500 what the list calls AV1', async () => {
    const { master } = await follow((await source('Aurora', device([mp4]))).TranscodingUrl); assert.match(master, /VIDEO-RANGE=SDR/)
    assert.equal(/CODECS="av01\.0\.\d\dM\.10,opus"/i.test(master), differs({ jellyfin: false, peebee: true }), master)
  })
  test('HLS-3230 the rate changes between two pieces without a gap', { skip: TARGET !== 'peebee' }, () => talking(api, async () => {
    const s = await follow((await source('Aurora', device([ts]))).TranscodingUrl), f = join(tmp, 'rates.ts'), rates = [2000000, 150000, 900000], every = 3, all = []
    for (const [n, piece] of s.pieces.entries()) {
      const u = new URL(piece, 'http://x'); u.searchParams.set('VideoBitrate', rates[Math.floor(n / every) % 3]); u.searchParams.set('Follows', '1'); if (n && n % every === 0) u.searchParams.set('Joined', '1')
      all.push((await load(u.pathname + u.search))[0].buf)
    }
    writeFileSync(f, Buffer.concat(all))
    const times = kind => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', kind, '-show_entries', 'packet=pts_time', '-of', 'json', f])).packets.map(p => +p.pts_time).sort((a, b) => a - b), v = times('v'), a = times('a')
    // Every picture is there once and in its place, and no sound is missing. Some of it comes twice, at the same moment.
    assert.equal(v.length, 480); assert.deepEqual(v.map((t, i) => [i, t - v[0] - i / 24]).filter(([, off]) => Math.abs(off) > 0.01), [])
    assert.deepEqual(a.slice(1).map((t, i) => [a[i], t - a[i]]).filter(([, step]) => step > 0.03), [])
    const size = n => all[n].length; assert.ok([1, 7].every(n => size(4) * 1.5 < size(n)), `${[1, 4, 7].map(size)} bytes`)
  }))
  test('HLS-11 a device without the picture gets H.264', async () => {
    const s = await follow((await source('Aurora', device([ts]))).TranscodingUrl), out = look('h264.ts', await load(s.pieces[0]))
    assert.equal(s.head, undefined); assert.equal(out.streams.find(t => t.codec_type === 'video').codec_name, 'h264')
  })
  test('HLS-11 DIFF-1501 on a slow line the picture is made smaller', async () => {
    const s = await follow((await source('Aurora', device([ts, mp4]), { MaxStreamingBitrate: 100000 })).TranscodingUrl), out = look('slow', await load(...[s.head, s.pieces[0]].filter(Boolean)))
    assert.equal(out.streams.find(t => t.codec_type === 'video').codec_name, differs({ jellyfin: 'vp9', peebee: 'h264' }))
  })
})

describe('subtitles', 60000, ({ test, before }) => {
  before(filled)
  const vtt = (id, i) => api.get(`/Videos/${id}/${id}/Subtitles/${i}/0/Stream.vtt`)
  test('SUB-1 embedded subtitles come as WebVTT', async () => {
    const r = await vtt((await api.movie('Deep Trench')).Id, 2)
    assert.equal(r.status, 200); assert.match(r.type, /^text\/vtt/); assert.match(r.text, /^\uFEFF?WEBVTT/)
    const secs = t => t.split(':').reduce((a, x) => a * 60 + +x, 0)
    const cues = [...r.text.matchAll(/([\d:.]+) --> ([\d:.]+).*\r?\n(.+)/g)].map(m => [secs(m[1]), secs(m[2]), m[3].trim()])
    const want = [[1, 3, 'Hello from the trench'], [5, 7, 'Still going down']]
    assert.equal(cues.length, want.length, r.text)
    want.forEach(([from, to, text], i) => { assert.equal(cues[i][2], text); assert.ok(Math.abs(cues[i][0] - from) < 0.1 && Math.abs(cues[i][1] - to) < 0.1, `${cues[i]}`) })
  })
  test('SUB-2 a subtitle comes with its address', async () => {
    const s = await pick(api, (await api.movie('Deep Trench')).Id), t = s.MediaStreams.find(x => x.Type === 'Subtitle')
    assert.equal(t.DeliveryMethod, 'External'); const r = await api.get(t.DeliveryUrl, { anonymous: true })
    assert.equal(r.status, 200); assert.match(r.text, /Hello from the trench/)
  })
  test('SUB-3 subtitles as SRT and as a list', async () => {
    const { Id } = await api.movie('Deep Trench'), at = end => api.get(`/Videos/${Id}/${Id}/Subtitles/2/0/Stream.${end}`)
    const srt = await at('srt'); assert.equal(srt.status, 200)
    assert.match(srt.text.replaceAll('\r', ''), /^\uFEFF?1\n00:00:01,0\d\d --> 00:00:03,0\d\d\nHello from the trench\n\n2\n00:00:05,0\d\d --> 00:00:07,0\d\d\nStill going down\n/)
    const list = await at('js'); assert.equal(list.status, 200); assert.match(list.type, /json/)
    assert.deepEqual(list.json.TrackEvents.map(e => [e.Id, e.Text, Math.round(e.StartPositionTicks / 1e7), Math.round(e.EndPositionTicks / 1e7)]), [['1', 'Hello from the trench', 1, 3], ['2', 'Still going down', 5, 7]])
    const only = (await api.post(`/Items/${Id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile: { DirectPlayProfiles: [{ Container: 'mkv', Type: 'Video' }], TranscodingProfiles: [], SubtitleProfiles: [{ Format: 'srt', Method: 'External' }] } })).json
    const t = only.MediaSources[0].MediaStreams.find(x => x.Type === 'Subtitle'); assert.equal(t.DeliveryMethod, 'External'); assert.match((await api.get(t.DeliveryUrl, { anonymous: true })).text, /00:00:01,0\d\d --> /)
    // A device that reads them in the film itself needs no second copy, as long as it gets the film as it is.
    const way = async (Container, ...more) => (await api.post(`/Items/${Id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile: { DirectPlayProfiles: [{ Container, Type: 'Video' }], TranscodingProfiles: [{ Type: 'Video', Container: 'ts', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls' }], SubtitleProfiles: [{ Format: 'srt', Method: 'External' }, { Format: 'srt', Method: 'Embed', ...more[0] }] } })).json.MediaSources[0].MediaStreams.find(x => x.Type === 'Subtitle').DeliveryMethod
    assert.deepEqual([await way('mkv'), await way('mkv', { Container: 'mkv' }), await way('mkv', { Container: 'mp4' }), await way('mp4')], ['Embed', 'Embed', 'External', 'External'])
  })
  test('DIFF-3 a subtitle track that does not exist', async () => {
    assert.equal((await vtt((await api.movie('Deep Trench')).Id, 9)).status, differs({ jellyfin: 500, peebee: 404 }))
  })
})

describe('subtitle files', 60000, ({ test, before, after }) => {
  const dir = join(tmp, 'subtitled'), at = (film, end) => join(dir, film, `${film}${end}`), srt = words => `1\n00:00:01,000 --> 00:00:03,000\n${words}\n`
  const ass = `[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Arial,20\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,Signs\n`
  const put = (film, files) => { mkdirSync(join(dir, film), { recursive: true }); for (const [end, words] of Object.entries(files)) writeFileSync(at(film, end), words) }
  const only = Format => ({ DirectPlayProfiles: [{ Type: 'Video' }], TranscodingProfiles: [], SubtitleProfiles: [{ Format, Method: 'External' }] })
  const tracks = async (name, kind = 'Subtitle') => (await api.item((await api.movie(name)).Id)).MediaStreams.filter(t => t.Type === kind)
  const sent = async (name, format = 'vtt') => (await pick(api, (await api.movie(name)).Id, only(format))).MediaStreams.filter(t => t.Type === 'Subtitle' && t.IsExternal)
  const count = n => async () => (await tracks('Kelp')).length === n
  before(async () => {
    await filled()
    put('Kelp (2020)', { '.srt': srt('plain'), '.en.srt': srt('english'), '.eng.forced.srt': srt('forced'), '.fr.sdh.srt': srt('sourds'), '.German.default.srt': srt('deutsch'), '.nl.vtt': 'WEBVTT\n\n00:01.000 --> 00:03.000\nhollands\n',
      '.pt-BR.srt': srt('brasil'), '.Notes.srt': srt('titled'), '.sv.ass': ass, '-en.srt': srt('a dash'), ' more.fi.srt': srt('more'), '.da.srt': '', '.no.srt': 'nothing', '.txt': srt('text') })
    writeFileSync(join(dir, 'Kelp (2020)/other.srt'), srt('another name')); copyFileSync(file('Deep Trench (2023)').replace(/\.mp4$/, '.mkv'), at('Kelp (2020)', '.mkv'))
    put('Old Words (2001)', { '.cs.srt': Buffer.concat([Buffer.from('1\r\n00:00:01,000 --> 00:00:03,000\r\n'), Buffer.from([0xe8, 0x65, 0x9a, 0x74, 0x69, 0x6e, 0x61, 13, 10])]), '.ru.srt': Buffer.from('\uFEFF' + srt('юникод'), 'utf16le') })
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file('A Green Sea (2005)'), '-f', 'lavfi', '-i', 'sine=frequency=2000:duration=8', '-map', '0:v', '-map', '0:a', '-map', '1:a', '-c', 'copy', '-c:a:1', 'aac', '-ac:a:1', '1', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=fre', at('Old Words (2001)', '.mkv')])
    put('Twice (2003)', { '.cs.ass': Buffer.from(ass.replace('Signs', '\xe8e\x9atina'), 'latin1') }); copyFileSync(file('A Green Sea (2005)'), at('Twice (2003)', '.mp4'))
    put('Country (2002)', { '.en-US.srt': srt('color') }); copyFileSync(file('A Green Sea (2005)'), at('Country (2002)', '.mp4'))
    assert.equal((await addLibrary(api, 'Subtitled', 'movies', dir)).status, 204)
    await scan(api, 'the subtitled films', async () => { const all = (await api.movies()).Items; return ['Kelp', 'Old Words', 'Twice', 'Country'].every(n => all.some(i => plain(i.Name) === n && i.RunTimeTicks > 0)) })
  })
  after(async () => { await api.del('/Library/VirtualFolders?name=Subtitled') })
  test('SUB-4 SUB-5 files beside a film are its subtitles', async () => {
    const t = (await tracks('Kelp')).filter(x => x.IsExternal)
    assert.deepEqual(t.map(x => [x.Language, x.Title, x.IsDefault, x.IsForced, x.IsHearingImpaired, x.Codec]), [
      ['eng', undefined, false, false, false, 'subrip'], ['eng', undefined, false, true, false, 'subrip'], ['fra', undefined, false, false, true, 'subrip'], ['deu', undefined, true, false, false, 'subrip'], ['nld', undefined, false, false, false, 'webvtt'],
      [undefined, 'Notes', false, false, false, 'subrip'], ['pt-br', undefined, false, false, false, 'subrip'], [undefined, undefined, false, false, false, 'subrip'], ['swe', undefined, false, false, false, 'ass']])
    assert.deepEqual(t.map(x => x.DisplayTitle), ['English - SUBRIP - External', 'English - Forced - SUBRIP - External', 'French - Hearing Impaired - SUBRIP - External', 'German - Default - SUBRIP - External', 'Dutch - WEBVTT - External',
      'Notes - Undefined - SUBRIP - External', 'Portuguese (Brazil) - SUBRIP - External', 'Undefined - SUBRIP - External', 'Swedish - ASS - External'])
    assert.ok(t.every(x => x.SupportsExternalStream && x.Path.startsWith(join(dir, 'Kelp (2020)'))))
  })
  test('SUB-6 subtitle files come before what is in the film', async () => {
    const i = await api.item((await api.movie('Kelp')).Id), all = i.MediaStreams
    assert.deepEqual(all.map(t => [t.Index, t.Type]), [...Array(9).keys()].map(n => [n, 'Subtitle']).concat([[9, 'Video'], [10, 'Audio'], [11, 'Subtitle']]))
    assert.deepEqual([i.HasSubtitles, i.MediaSources[0].DefaultAudioStreamIndex, i.MediaSources[0].DefaultSubtitleStreamIndex], [true, 10, 3])
    assert.equal((await pick(api, (await api.movie('Old Words')).Id)).DefaultSubtitleStreamIndex, 0)
  })
  test('SUB-7 DIFF-31 the words are right in each form', async () => {
    const words = { vtt: /00:01\.000 --> 00:0?0?:?03\.000/, srt: /^\uFEFF?1\r?\n00:00:01,000 --> 00:00:03,000/ }
    for (const form of ['vtt', 'srt']) {
      const got = []
      for (const t of await sent('Kelp', form)) { if (!t.DeliveryUrl) { got.push(null); continue } const r = await api.get(t.DeliveryUrl, { anonymous: true }); assert.equal(r.status, 200); assert.match(r.text, words[form]); got.push(r.text.trim().split('\n').at(-1)) }
      assert.deepEqual(got, ['english', 'forced', 'sourds', 'deutsch', 'hollands', 'titled', 'brasil', 'plain', differs({ jellyfin: null, peebee: 'Signs' })])
    }
    const old = await sent('Old Words'); assert.deepEqual(await Promise.all(old.map(async t => (await api.get(t.DeliveryUrl)).text.trim().split('\n').at(-1))), ['čeština', 'юникод'])
    const inside = (await pick(api, (await api.movie('Kelp')).Id, only('vtt'))).MediaStreams.at(-1); assert.match((await api.get(inside.DeliveryUrl)).text, /Hello from the trench/)
  })
  test('SUB-7 two forms at once', async () => {
    const { Id } = await api.movie('Twice'), all = await Promise.all(['vtt', 'ass', 'srt'].map(form => api.get(`/Videos/${Id}/${Id}/Subtitles/0/0/Stream.${form}`)))
    for (const r of all) { assert.equal(r.status, 200); assert.match(r.text, /čeština/) }
  })
  test('SUB-13 DIFF-775 languages to choose from', async () => {
    const lib = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Subtitled').ItemId, of = async type => (await api.get(`/Items/Filters2?userId=${api.userId}&parentId=${lib}&includeItemTypes=${type}`)).json
    const all = await of('Movie'), values = l => l.map(x => x.Value).sort()
    assert.deepEqual(values(all.AudioLanguages), ['eng', differs({ jellyfin: 'fre', peebee: 'fra' }), 'und']); assert.deepEqual(values(all.SubtitleLanguages), ['ces', 'deu', 'eng', 'fra', 'nld', 'pt-br', 'rus', 'swe', 'und'])
    assert.deepEqual(all.SubtitleLanguages.filter(x => /ces|eng|pt|und/.test(x.Value)).map(x => x.Name), ['Czech (ces)', 'English (eng)', 'Portuguese (Brazil) (pt-br)', 'Undetermined (und)'])
    const none = await of('Episode'); assert.deepEqual([none.AudioLanguages, none.SubtitleLanguages], [[], []])
    const has = async q => names(await api.movies(`parentId=${lib}&${q}`)); assert.deepEqual(await has('audioLanguages=fra'), differs({ jellyfin: [], peebee: ['Old Words'] })); assert.deepEqual(await has('audioLanguages=fre'), ['Old Words']); assert.deepEqual(await has('subtitleLanguages=ces'), ['Old Words', 'Twice'])
    assert.ok(!('HasSubtitles' in await api.item((await api.movie('Red Tide')).Id)))
  })
  test('DIFF-32 a language with a country', async () => {
    const [t] = await tracks('Country'); assert.deepEqual([t.Language, t.Title], differs({ jellyfin: [undefined, 'en-US'], peebee: ['eng', 'en-US'] }))
  })
  test('SUB-9 choosing the sound by its number in the list', async () => {
    const { Id } = await api.movie('Old Words'), sounds = await tracks('Old Words', 'Audio'); assert.deepEqual(sounds.map(t => [t.Index, t.Language]), [[3, 'eng'], [4, 'fra']])
    const pitch = async n => {
      const s = (await api.post(`/Items/${Id}/PlaybackInfo?userId=${api.userId}`, { AudioStreamIndex: n, MediaSourceId: Id, DeviceProfile: { ...BROWSER, DirectPlayProfiles: [] } })).json.MediaSources[0], p = await open(api, s.TranscodingUrl)
      const f = join(tmp, 'sound.ts'); writeFileSync(f, await segment(api, p.segments[0]))
      const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', f, '-map', '0:a', '-t', '1', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']); let up = 0
      for (let i = 2; i < raw.length; i += 2) if (raw.readInt16LE(i - 2) < 0 && raw.readInt16LE(i) >= 0) up++
      return up / (raw.length / 96000)
    }
    const [first, second] = [await pitch(3), await pitch(4)]; assert.ok(Math.abs(first - 660) < 30 && Math.abs(second - 2000) < 60, `${first} and ${second} Hz`)
  })
  test('SUB-8 subtitle files that come and go', async () => {
    const { Id } = await api.movie('Kelp'); put('Kelp (2020)', { '.it.srt': srt('italiano') }); await scan(api, 'the new subtitle', count(11))
    const t = (await sent('Kelp')).find(x => x.Language === 'ita'); assert.match((await api.get(t.DeliveryUrl)).text, /italiano/)
    rmSync(at('Kelp (2020)', '.it.srt')); await scan(api, 'it to go', count(10)); assert.equal((await api.movie('Kelp')).Id, Id)
  })
})

describe('subtitles made of pictures, and with styles', 60000, ({ test, before, after }) => {
  const dir = join(tmp, 'drawn'), id = {}, VTT = { Format: 'vtt', Method: 'External' }
  const ass = "[Script Info]\nScriptType: v4.00+\nPlayResX: 320\nPlayResY: 180\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Sign,Arial,20,&H0000FFFF,&H0,&H0,&H0,0,0,0,0,100,100,0,0,1,1,0,8,10,10,10,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.00,Sign,,0,0,0,,{\\pos(40,60)}Exit, please\n"
  const ask = async (n, SubtitleStreamIndex, ...takes) => (await api.post(`/Items/${id[n]}/PlaybackInfo?userId=${api.userId}`, { MediaSourceId: id[n], SubtitleStreamIndex, DeviceProfile: { ...BROWSER, DirectPlayProfiles: [{ Type: 'Video', Container: 'mkv', VideoCodec: 'h264' }], SubtitleProfiles: takes } })).json.MediaSources[0]
  const track = (m, n) => m.MediaStreams.find(t => t.Index === n), near = (got, want) => assert.ok(want ? got && got.every((v, i) => Math.abs(v - want[i]) <= 3) : got === null, `${got} instead of ${want}`)
  // What shows at each of `times`, asking for the pieces in that order.
  const shows = async (n, times) => {
    const m = await ask(n, 2, VTT); assert.equal(m.SupportsDirectPlay, false); const p = await open(api, m.TranscodingUrl), out = []
    for (const t of times) { let from = 0, k = 0; while (from + p.lengths[k] <= t) from += p.lengths[k++]; const f = join(tmp, 'drawn.ts'); writeFileSync(f, await segment(api, p.segments[k])); out.push(bright(f, t - from)) }
    return out
  }
  before(async () => {
    await filled(); const boxes = k => [[1, 3, 100, 140, 120, 20], [4.5, 13, 20, 10, 60, 20]].map(([a, b, ...at]) => [a, b, ...at.map(v => v * k)]); writeFileSync(join(tmp, 'same.sup'), sup(320, 180, boxes(1))); writeFileSync(join(tmp, 'large.sup'), sup(1920, 1080, boxes(6))); writeFileSync(join(tmp, 'sign.ass'), ass)
    const film = (name, height, text, ...more) => { mkdirSync(join(dir, name), { recursive: true }); execFileSync('ffmpeg', ['-v', 'error', '-y', '-copyts', '-f', 'lavfi', '-i', `color=c=black:s=320x${height}:r=24:d=16`, '-f', 'lavfi', '-i', 'sine=duration=16', '-i', join(tmp, text), '-map', '0:v', '-map', '1:a', '-map', '2:s', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-c:s', 'copy', '-disposition:s:0', '0', ...more, join(dir, name, `${name}.mkv`)]) }
    film('Disc (2001)', 180, 'same.sup'); film('Wide (2002)', 134, 'large.sup'); film('Dvd (2003)', 180, 'same.sup', '-c:s', 'dvdsub', '-bsf:s', 'setts=duration=2000'); film('Styled (2004)', 180, 'sign.ass'); writeFileSync(join(dir, 'Styled (2004)/Styled (2004).en.ass'), ass)
    assert.equal((await addLibrary(api, 'Drawn', 'movies', dir)).status, 204)
    await scan(api, 'the films with picture subtitles', async () => { for (const i of (await api.movies()).Items) if (i.RunTimeTicks > 0) id[plain(i.Name)] = i.Id; return ['Disc', 'Wide', 'Dvd', 'Styled'].every(n => id[n]) }); if (TARGET === 'jellyfin') await sleep(1000)
  })
  after(async () => { await api.del('/Library/VirtualFolders?name=Drawn') })
  test('SUB-10 picture subtitles are drawn in', async () => {
    const t = track(await ask('Disc', 2, VTT), 2); assert.deepEqual([t.Codec, t.IsTextSubtitleStream, t.DeliveryMethod], ['PGSSUB', false, 'Encode']); assert.equal(track(await ask('Dvd', 2, VTT), 2).Codec, 'DVDSUB')
    for (const none of [undefined, -1]) { const m = await ask('Disc', none, VTT); assert.deepEqual([m.SupportsDirectPlay, m.TranscodingUrl], [true, undefined]) }
    const [none, low, gone, high] = await shows('Disc', [0.5, 2, 3.5, 6]); near(none, null); near(low, [100, 140, 120, 20]); near(gone, null); near(high, [20, 10, 60, 20])
    const [wide, wider] = await shows('Wide', [2, 6]); near(wide, [114, 104, 90, 15]); near(wider, [55, 8, 45, 15]); near((await shows('Dvd', [6]))[0], [20, 10, 60, 20])
  })
  test('HLS-3230 a subtitle stays where it was when the rate changes', { skip: TARGET !== 'peebee' }, () => talking(api, async () => {
    const p = await open(api, (await ask('Disc', 2, VTT)).TranscodingUrl), f = join(tmp, 'drawn.ts'); let from = 0, k = 0; while (from + p.lengths[k] <= 6) from += p.lengths[k++]
    writeFileSync(f, await segment(api, p.segments[k].replace(/VideoBitrate=\d+/, 'VideoBitrate=200000') + '&Follows=1&Joined=1')); near(bright(f, 6 - from), [20, 10, 60, 20]); assert.ok(measure('drawn.ts', readFileSync(f)).streams.some(t => t.codec_type === 'audio'))
  }))
  test('HLS-1190 DIFF-1191 a stream ends with the film', async () => {
    // The last subtitle of this one doesn't say when it ends.
    const p = await open(api, (await ask('Dvd', 2, VTT)).TranscodingUrl), last = +measure('last.ts', await segment(api, p.segments.at(-1))).format.duration
    assert.equal(Math.abs(last - p.lengths.at(-1)) < 0.7, differs({ jellyfin: false, peebee: true }), `${last} s, not ${p.lengths.at(-1)}`)
  })
  test('DIFF-774 seeking to where a subtitle shows', async () => { near((await shows('Disc', [10]))[0], differs({ jellyfin: null, peebee: [20, 10, 60, 20] })) })
  test('SUB-11 subtitles with their styles', async () => {
    const m = await ask('Styled', 0, VTT, { Format: 'ass', Method: 'External' }); assert.equal(m.SupportsDirectPlay, true)
    for (const n of [0, 3]) { const t = track(m, n); assert.equal(t.DeliveryMethod, 'External'); assert.match(t.DeliveryUrl, /\/Stream\.ass\?/); const r = await api.get(t.DeliveryUrl, { anonymous: true }); assert.equal(r.status, 200); assert.match(r.type, /^text\/x-ssa/); assert.match(r.text, /^\uFEFF?\[Script Info\]/); assert.match(r.text, /Style: Sign,[^\n]*&H0000FFFF/); assert.match(r.text, /Dialogue: 0,0:00:01\.0\d,0:00:03\.0\d,Sign,,0+,0+,0+,,\{\\pos\(40,60\)\}Exit, please/) }
  })
  test('SUB-12 picture subtitles for a device that shows them', async () => {
    const m = await ask('Disc', 2, VTT, { Format: 'pgssub', Method: 'External' }), t = track(m, 2); assert.deepEqual([m.SupportsDirectPlay, t.DeliveryMethod], [true, 'External'])
    const r = await api.get(t.DeliveryUrl, { anonymous: true }), f = join(tmp, 'got.sup'); assert.equal(r.status, 200); writeFileSync(f, r.buf); assert.equal(r.buf.length, readFileSync(join(tmp, 'same.sup')).length)
    const times = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', f]).toString().trim().split('\n').map(parseFloat); assert.deepEqual([...new Set(times)].map(x => Math.round(x * 10) / 10), [1, 3, 4.5, 13])
  })
})

describe('what a film says about itself', 60000, ({ test, before, after }) => {
  before(filled)
  after(async () => { await api.del('/Library/VirtualFolders?name=Local') })
  test('LIB-780 LIB-781 LIB-782 LIB-783 DIFF-780 film metadata from disk', async () => {
    const root = join(tmp, 'local'), source = file('Red Tide (2019)'), tagged = join(tmp, 'tagged.mp4')
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', source, '-c', 'copy', '-metadata', 'description=Inside the film', tagged])
    const put = (name, from) => {
      const dir = join(root, name); mkdirSync(dir, { recursive: true })
      copyFileSync(from, join(dir, name + '.mp4'))
      return join(dir, name + '.nfo')
    }
    writeFileSync(put('Bay (2004)', tagged), '<movie><title>Other</title></movie>')
    writeFileSync(join(root, 'Bay (2004)', 'movie.nfo'), '<movie><title>Rock &amp; Roll</title><plot><![CDATA[Waves & wind]]></plot><year>1999</year>' +
      '<genre>Drama</genre><genre>Action / Adventure</genre><genre>DRAMA</genre><studio>First &amp; Co.</studio><studio>FIRST &amp; CO.</studio>' +
      '<actor><name>Bea Actor</name><role>Captain</role><order>3</order></actor><actor><name>Ann Actor</name><role>Pilot</role><order>1</order></actor>' +
      '<director>Dee Dir</director><writer>Wes Writer</writer></movie>')
    writeFileSync(put('Reef (2005)', tagged), '<movie><title>Coral</title><genre>drama</genre><studio>First &amp; Co.</studio><actor><name>Bea Actor</name><role>Guest</role></actor><director>Ann Actor</director></movie>')
    put('Sea (2006)', source)
    const embed = (name, ext, ...tags) => {
      const dir = join(root, name); mkdirSync(dir)
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', source, '-c', 'copy', ...tags, join(dir, name + '.' + ext)])
    }
    embed('Shore (2007)', 'mp4', '-metadata', 'comment=Note', '-metadata', 'description=Brief', '-metadata', 'synopsis=The full story')
    embed('Squall (2008)', 'mkv', '-metadata', 'comment=Note', '-metadata', 'description=Wind and rain',
      '-metadata:s:v:0', 'description=Video', '-metadata:s:a:0', 'synopsis=Audio')
    embed('Tide (2009)', 'mp4', '-metadata', 'comment=High water')
    embed('Wave (2010)', 'mkv', '-metadata', 'description=Brief', '-metadata:s:v:0', 'synopsis=Rising seas')
    assert.equal((await addLibrary(api, 'Local', 'movies', root)).status, 204)
    const lib = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Local').ItemId
    const list = async fields => (await api.movies(`parentId=${lib}&fields=${fields}`)).Items
    await scan(api, 'the seven local films', async () => { const all = await list(''); return all.length === 7 && all.every(i => i.RunTimeTicks > 0) })
    const films = await list('Overview')
    assert.deepEqual(films.map(i => [i.Name, i.ProductionYear, i.Overview]), [
      ['Coral', 2005, 'Inside the film'], ['Rock & Roll', 1999, 'Waves & wind'], ['Sea (2006)', 2006, undefined],
      ['Shore (2007)', 2007, 'The full story'], ['Squall (2008)', 2008, 'Wind and rain'], ['Tide (2009)', 2009, 'High water'],
      ['Wave (2010)', 2010, 'Rising seas']
    ])
    const namesOf = items => items.map(i => i.Name)
    const people = items => items.map(i => [i.Name, i.Role, i.Type])
    const bay = await api.item(films[1].Id)
    assert.equal(bay.Overview, 'Waves & wind')
    assert.deepEqual(bay.Genres, ['Drama', 'Action', 'Adventure'])
    assert.deepEqual(namesOf(bay.GenreItems), bay.Genres)
    assert.deepEqual(namesOf(bay.Studios), ['First & Co.'])
    assert.deepEqual(people(bay.People), [
      ['Ann Actor', 'Pilot', 'Actor'], ['Bea Actor', 'Captain', 'Actor'], ['Dee Dir', '', 'Director'], ['Wes Writer', '', 'Writer']
    ])
    const [coral, listedBay, sea] = await list('Genres,Studios,People')
    for (const field of ['Genres', 'GenreItems', 'Studios', 'People']) {
      assert.deepEqual(listedBay[field], bay[field])
      assert.deepEqual(sea[field], [])
    }
    assert.deepEqual(people(coral.People), [['Bea Actor', 'Guest', 'Actor'], ['Ann Actor', '', 'Director']])
    for (const [first, second] of [[coral.GenreItems[0], bay.GenreItems[0]], [coral.Studios[0], bay.Studios[0]], [coral.People[0], bay.People[1]]]) {
      assert.match(first.Id, /^[a-f0-9]{32}$/)
      assert.equal(first.Id, second.Id)
    }
    await until('the people index', async () => (await api.get('/Persons?searchTerm=Ann%20Actor')).json.Items?.some(i => i.Id === bay.People[0].Id), 4500)
    const movieQuery = 'recursive=true&includeItemTypes=Movie&sortBy=SortName'
    for (const [plural, type, item, nameKey, idKey] of [
      ['Persons', 'Person', bay.People[0], 'person', 'personIds'],
      ['Genres', 'Genre', bay.GenreItems[0], 'genres', 'genreIds'],
      ['Studios', 'Studio', bay.Studios[0], 'studios', 'studioIds']
    ]) {
      const name = encodeURIComponent(item.Name)
      const path = `/${plural}`
      for (const details of [`${path}/${encodeURIComponent(item.Name)}`, `/Items/${item.Id}`]) {
        const r = await api.get(details)
        assert.equal(r.status, 200, details)
        assert.deepEqual([r.json.Id, r.json.Type, r.json.MovieCount], [item.Id, type, 2])
      }
      const r = await api.get(`${path}?parentId=${lib}&searchTerm=${name}&limit=1&sortBy=SortName`)
      assert.equal(r.status, 200)
      assert.deepEqual([r.json.Items.map(i => i.Id), r.json.TotalRecordCount, r.json.StartIndex], [[item.Id], 1, 0])
      const emptyPage = await api.get(`${path}?parentId=${lib}&searchTerm=${name}&startIndex=1&limit=1`)
      assert.deepEqual([emptyPage.json.Items, emptyPage.json.TotalRecordCount, emptyPage.json.StartIndex], [[], 1, 1])
      for (const filter of [`${nameKey}=${name}`, `${idKey}=${item.Id}`]) {
        assert.deepEqual(names((await api.get(`/Items?${movieQuery}&${filter}`)).json), ['Coral', 'Rock & Roll'], filter)
      }
    }
    assert.deepEqual(names((await api.get(`/Items?${movieQuery}&person=${encodeURIComponent(bay.People[0].Name)}&personTypes=Actor`)).json), ['Rock & Roll'])
    assert.deepEqual(names((await api.get(`/Items?${movieQuery}&person=ann%20actor`)).json), [])
    assert.deepEqual(names((await api.get(`/Items?${movieQuery}&personIds=${bay.People[0].Id}&personTypes=Actor`)).json), ['Rock & Roll'])
    // Ann acts in one film and directs the other. The credit must match on the same film.
    const persons = async query => namesOf((await api.get(`/Persons?parentId=${lib}&${query}`)).json.Items).sort()
    assert.deepEqual(await persons('personTypes=Director'), ['Ann Actor', 'Dee Dir'])
    assert.deepEqual(await persons('personTypes=actor'), [])
    assert.deepEqual(await persons(`appearsInItemId=${coral.Id}&personTypes=Actor`), ['Bea Actor'])
    assert.deepEqual(await persons(`appearsInItemId=${bay.Id}&excludePersonTypes=Actor,Writer`), ['Dee Dir'])
    assert.deepEqual(await persons(`appearsInItemId=${sea.Id}`), [])
    // What an app offers to filter this library by.
    const genres = (await api.get(`/Genres?parentId=${lib}`)).json.Items.map(i => ({ Name: i.Name, Id: i.Id }))
    assert.ok(genres.length >= 3)
    assert.deepEqual((await api.get(`/Items/Filters2?parentId=${lib}&includeItemTypes=Movie`)).json.Genres, genres)
    assert.deepEqual((await api.get(`/Items/Filters?parentId=${lib}&includeItemTypes=Movie`)).json.Genres, namesOf(genres))
    const twoGenres = bay.GenreItems.slice(0, 2).map(i => i.Id).join('%7C')
    const localQuery = `${movieQuery}&parentId=${lib}`
    assert.deepEqual(names((await api.get(`/Items?${localQuery}&genreIds=${twoGenres}`)).json),
      differs({ jellyfin: names(await api.movies(localQuery)), peebee: ['Coral', 'Rock & Roll'] }))
    const studios = await api.get(`/Studios?parentId=${lib}&enableTotalRecordCount=false`)
    assert.deepEqual([studios.json.Items.map(i => i.Id), studios.json.TotalRecordCount], [[bay.Studios[0].Id], 0])
    assert.ok((await list('')).every(i => ['Overview', 'Genres', 'GenreItems', 'Studios', 'People'].every(field => i[field] === undefined)))
    for (const [has, expected] of [[true, ['Coral', 'Rock & Roll', 'Shore', 'Squall', 'Tide', 'Wave']], [false, ['Sea']]]) {
      assert.deepEqual(names(await api.movies(`parentId=${lib}&hasOverview=${has}`)), expected)
    }
  })
})

describe('versions of a film', 60000, ({ test, before, after }) => {
  const dir = join(tmp, 'versions'), long = file('Long Drift (2010)'), short = file('A Green Sea (2005)'); let all
  const put = (film, ...files) => { mkdirSync(join(dir, film), { recursive: true }); for (const [n, from] of files) copyFileSync(from, join(dir, film, `${n}.mp4`)) }
  const film = n => all.find(i => i.Name.startsWith(n)), sources = async (id, body = {}, a = api) => (await a.post(`/Items/${id}/PlaybackInfo?userId=${a.userId}`, body)).json.MediaSources, called = l => l.map(m => m.Name)
  const told = async (path, source, seconds) => { assert.equal((await api.post(`/Sessions/Playing${path}`, { ItemId: film('Dash').Id, MediaSourceId: source, PositionTicks: seconds * 1e7, PlaySessionId: 'e2e', CanSeek: true, PlayMethod: 'DirectPlay' })).status, 204); if (TARGET === 'jellyfin') await sleep(300) }
  before(async () => {
    await filled(); put('Dash (2001)', ['Dash (2001) - 720p', long], ['Dash (2001) - 1080p', long], ['Dash (2001) - 2160p', short], ['Dash (2001)-trailer', short]); writeFileSync(join(dir, 'Dash (2001)/Dash (2001) - 720p.en.srt'), '1\n00:00:01,000 --> 00:00:03,000\nsmall\n')
    put('Mix (2002)', ['Mix (2002) - Édition longue', short], ['Mix (2002) - Zeta', short], ['Mix (2002) - Alpha', short], ['Mix (2002).480p', short], ['Mix (2002) [1080p]', short], ['Mix (2002)', short]); put('Parts (2003)', ['Parts (2003) - cd1', short], ['Parts (2003) - cd2', long]); for (const n of [1, 2]) copyFileSync(n === 1 ? short : long, join(dir, `Halved (2006) part${n}.mp4`))
    put('Space (2004)', ['Space (2004) Extended', short], ['Space (2004)', short]); put('Large (2005)', ['Large (2005) - 1080p', short], ['Large (2005) - 4K', short])
    assert.equal((await addLibrary(api, 'Versions', 'movies', dir)).status, 204); const lib = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Versions').ItemId
    await scan(api, 'the versions', async () => { all = (await api.movies(`parentId=${lib}&fields=MediaSources,MediaSourceCount,Path`)).Items; return all.length >= 6 && all.every(i => i.RunTimeTicks > 0) && film('Dash')?.MediaSources.length === 3 })
    if (TARGET === 'jellyfin') { await sleep(2000); all = (await api.movies(`parentId=${lib}&fields=MediaSources,MediaSourceCount,Path`)).Items }
  })
  after(async () => { await api.del('/Library/VirtualFolders?name=Versions') })
  test('VER-1 VER-2 one film with its versions', async () => {
    const d = film('Dash'); assert.deepEqual([called(d.MediaSources), d.MediaSourceCount, d.MediaSources[0].Id, d.Path], [['2160p', '1080p', '720p'], 3, d.Id, join(dir, 'Dash (2001)/Dash (2001) - 2160p.mp4')]); assert.equal(new Set(d.MediaSources.map(m => m.Id)).size, 3)
    assert.deepEqual(d.MediaSources.map(m => [m.Path, m.Size, Math.round(m.RunTimeTicks / 1e7)]), [['2160p', short, 8], ['1080p', long, 400], ['720p', long, 400]].map(([n, f, s]) => [join(dir, `Dash (2001)/Dash (2001) - ${n}.mp4`), readFileSync(f).length, s]))
    assert.deepEqual(called(film('Mix').MediaSources), ['Mix (2002)', '[1080p]', '480p', 'Alpha', 'Édition longue', 'Zeta']); assert.equal(film('Parts').MediaSources.length, 1); assert.equal(all.filter(i => i.Name.startsWith('Dash')).length, 1)
  })
  test('VER-7 DIFF-5160 a film in two files', async () => {
    const more = async (id, a = api) => a.get(`/Videos/${id}/AdditionalParts?userId=${a.userId}`), ids = l => l.map(i => i.Id)
    assert.deepEqual(all.filter(i => i.PartCount).map(i => [plain(i.Name), i.PartCount, Math.round(i.RunTimeTicks / 1e7)]).sort(), [['Halved', 2, 8], ['Parts', 2, 8]]); assert.deepEqual((await more(film('Dash').Id)).json, { Items: [], TotalRecordCount: 0, StartIndex: 0 }); assert.equal((await more(NOWHERE)).status, 404)
    const kid = (await api.post('/Users/New', { Name: 'half', Password: 'half-Pass' })).json; await api.post(`/Users/${kid.Id}/Policy`, { ...kid.Policy, EnableAllFolders: false, EnabledFolders: [] }); const barred = await api.as('half', 'half', 'half-Pass')
    for (const name of ['Parts', 'Halved']) {
      const f = film(name), l = (await more(f.Id)).json.Items, [p] = l; assert.deepEqual(l.map(i => [i.Name, i.Type, i.ProductionYear, i.ParentId, Math.round(i.RunTimeTicks / 1e7)]), [[name, 'Video', f.ProductionYear, null, 400]]); assert.match(p.Path, /(cd|part)2\.mp4$/)
      assert.equal((await sources(p.Id)).length, 1); assert.equal(+(await api.call('HEAD', `/Videos/${p.Id}/stream?static=true`)).headers.get('content-length'), readFileSync(long).length)
      // It is watched by itself, and nothing lists it.
      await api.watched(f.Id); assert.equal((await api.state(p.Id)).Played, false); await api.watched(f.Id, false); await api.watched(p.Id); assert.equal((await api.state(f.Id)).Played, false); await api.watched(p.Id, false)
      await api.favourite(p.Id); await api.watchTo(p.Id, 120); assert.equal((await api.state(p.Id)).PlaybackPositionTicks, 120e7)
      for (const q of ['', '&includeItemTypes=Video', `&searchTerm=${name}`, '&isFavorite=true', '&filters=IsResumable']) assert.ok(!ids((await api.items(`recursive=true${q}`)).Items).includes(p.Id), q); assert.ok(!ids((await api.get(`/UserItems/Resume?userId=${api.userId}`)).json.Items).includes(p.Id)); assert.ok(!ids((await api.get(`/Items/Latest?userId=${api.userId}&limit=100`)).json).includes(p.Id))
      for (const at of [`/Items/${p.Id}?userId=${barred.userId}`, `/Videos/${f.Id}/AdditionalParts?userId=${barred.userId}`, ...(TARGET === 'peebee' ? [`/Videos/${p.Id}/stream?static=true`] : [])]) assert.equal((await barred.get(at)).status, 404, at)
    }
    await api.del(`/Users/${kid.Id}`)
    if (TARGET === 'peebee') { const [p] = (await more(film('Halved').Id)).json.Items; assert.equal(p.CanDelete, false); assert.equal((await api.del(`/Items/${p.Id}`)).status, 401); assert.ok(existsSync(p.Path)) }
  })
  test('VER-3 each version by its own ID', async () => {
    const d = film('Dash'), [big, , small] = d.MediaSources; assert.deepEqual(called(await sources(d.Id)), ['2160p', '1080p', '720p'])
    for (const m of [big, small]) { const l = await sources(d.Id, { MediaSourceId: m.Id }); assert.deepEqual(l.map(x => x.Id), [m.Id]) }
    const it = await api.item(small.Id); assert.deepEqual([plain(it.Name), it.Type, it.MediaSources.length], ['Dash', 'Movie', 3])
    for (const [m, f] of [[big, short], [small, long]]) for (const at of [`/Videos/${d.Id}/stream?static=true&mediaSourceId=${m.Id}`, `/Videos/${m.Id}/stream?static=true`]) assert.equal(+(await api.call('HEAD', at)).headers.get('content-length'), readFileSync(f).length, at)
    for (const [m, f] of [[big, short], [small, long]]) assert.equal((await api.get(`/Items/${m.Id}/Download`)).buf.length, readFileSync(f).length)
    const [s] = await sources(d.Id, { MediaSourceId: small.Id, DeviceProfile: { ...BROWSER, DirectPlayProfiles: [] } }), t = s.MediaStreams.find(x => x.Type === 'Subtitle'); assert.match((await api.get(t.DeliveryUrl, { anonymous: true })).text, /small/)
    const p = await open(api, s.TranscodingUrl); assert.ok(Math.abs(p.lengths.reduce((a, b) => a + b) - 400) < 1); await segment(api, p.segments[0])
    const none = await api.post(`/Items/${d.Id}/PlaybackInfo?userId=${api.userId}`, { MediaSourceId: '00000000000000000000000000000001' }); assert.deepEqual([none.status, none.json.MediaSources, none.json.ErrorCode], [200, [], 'NoCompatibleStream'])
    assert.equal((await api.get(`/Videos/${d.Id}/stream?static=true&mediaSourceId=00000000000000000000000000000001`)).status, 400)
  })
  test('VER-4 DIFF-776 going on with the version played last', async () => {
    const d = film('Dash'), middle = d.MediaSources[1]; await told('', middle.Id, 0); await told('/Progress', middle.Id, 150); await told('/Stopped', middle.Id, 150)
    assert.equal(called((await api.item(d.Id)).MediaSources)[0], '1080p'); assert.equal((await sources(d.Id))[0].Id, middle.Id); assert.equal((await api.state(middle.Id)).PlaybackPositionTicks, 150e7)
    assert.equal((await api.state(d.Id)).PlaybackPositionTicks, differs({ jellyfin: 0, peebee: 150e7 })); assert.equal((await api.get(`/UserItems/Resume?userId=${api.userId}`)).json.Items.filter(i => i.Name.startsWith('Dash')).length, 1)
    await api.watched(d.Id); for (const id of [d.Id, middle.Id]) assert.equal((await api.state(id)).Played, true); await api.watched(d.Id, false)
  })
  test('VER-5 previews of each version', async () => {
    const root = mkdtempSync(join(tmp, 'cuts-')), name = 'Cuts (2001)', clip = (label, colour, seconds) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${colour}:s=320x180:r=5:d=${seconds}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '5', '-pix_fmt', 'yuv420p', join(root, name, `${name}${label}.mp4`)]); mkdirSync(join(root, name)); clip('', 'red', 20); clip(' - Long', 'blue', 40)
    assert.equal((await api.post('/Library/VirtualFolders?name=Cuts&collectionType=movies&refreshLibrary=false', { LibraryOptions: { EnableRealtimeMonitor: false, EnableTrickplayImageExtraction: true, PathInfos: [{ Path: root }], TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: [] }] } })).status, 204)
    let id; const find = async () => { id ??= (await api.movies()).Items.find(i => plain(i.Name) === 'Cuts' && i.RunTimeTicks > 0)?.Id; return id && api.item(id) }; await scan(api, 'the cuts', async () => (await find())?.MediaSources.length === 2)
    if (TARGET === 'jellyfin') { await api.post(`/ScheduledTasks/Running/${(await api.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshTrickplayImages').Id}`); await until('the previews', async () => Object.keys((await find()).Trickplay).length === 2) }
    const i = await find(); assert.deepEqual(i.MediaSources.map(m => i.Trickplay[m.Id][320].ThumbnailCount), [2, 4])
    for (const [m, blue] of [[i.MediaSources[0], false], [i.MediaSources[1], true]]) { const r = await api.get(`/Videos/${i.Id}/Trickplay/320/0.jpg?mediaSourceId=${m.Id}`), f = join(tmp, 'cut.jpg'); assert.equal(r.status, 200); writeFileSync(f, r.buf); const [red, , b] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'format=rgb24,crop=300:160:10:10,scale=1:1:flags=area', '-f', 'rawvideo', '-']); assert.equal(b > red, blue) }
    await api.del('/Library/VirtualFolders?name=Cuts')
  })
  test('VER-6 DIFF-7700 versions of an episode', async () => {
    const root = mkdtempSync(join(tmp, 'takes-')), shows = {
      'Dash Show': [['Dash Show S01E01 - 720p', 'Dash Show S01E01 - 1080p', 'Dash Show S01E02'], ['1080p', '720p']],
      'Title Show': [['Title Show S01E01 - Pilot', 'Title Show S01E01 - Pilot - 720p', 'Title Show S01E01 - Pilot - 1080p'], ['1080p', '720p', 'Title Show S01E01 - Pilot']],
      'Dot Show': [['Dot.S01E01.Pilot.720p', 'Dot.S01E01.Pilot.1080p'], ['1080p', '720p']], 'Bracket Show': [['Bracket S01E01 [720p]', 'Bracket S01E01 [1080p]'], ['[1080p]', '[720p]']],
      'Word Show': [['Word S01E01', 'Word S01E01 - Extended', 'Word S01E01 1080p'], ['1080p', 'Word S01E01', 'Extended']], 'Other Show': [['Other S01E01', 'Other 1x01'], ['1x01', 'S01E01']], 'Été': [['Été S01E01 - Übersetzt', 'Été S01E01 - Zu Hause', 'Été S01E01 - Édition'], ['Édition', 'Übersetzt', 'Zu Hause']] }
    for (const [show, [files]] of Object.entries(shows)) { mkdirSync(join(root, show, 'Season 01'), { recursive: true }); for (const f of files) copyFileSync(short, join(root, show, 'Season 01', `${f}.mp4`)) }
    mkdirSync(join(root, 'Halves/Season 01'), { recursive: true }); for (const n of [1, 2]) copyFileSync(short, join(root, `Halves/Season 01/Halves S01E01 - part${n}.mp4`))
    writeFileSync(join(root, 'Dash Show/Season 01/Dash Show S01E01 - 720p.en.srt'), '1\n00:00:01,000 --> 00:00:03,000\nx\n')
    assert.equal((await addLibrary(api, 'Takes', 'tvshows', root)).status, 204); const lib = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Takes').ItemId
    const all = async () => (await api.items(`recursive=true&includeItemTypes=Episode&fields=MediaSources&parentId=${lib}`)).Items; await scan(api, 'the episodes', async () => { const l = await all(); const whole = l.filter(i => i.SeriesName !== 'Halves'); return l.length - whole.length === differs({ jellyfin: 1, peebee: 2 }) && whole.length === 8 && l.every(i => i.RunTimeTicks > 0) && whole.reduce((n, i) => n + i.MediaSources.length, 0) === 18 }); if (TARGET === 'jellyfin') await sleep(1000)
    const list = await all(), first = n => list.find(i => i.SeriesName === n && i.IndexNumber === 1); for (const [show, [, want]] of Object.entries(shows)) assert.deepEqual(called(first(show).MediaSources), want)
    assert.deepEqual(list.filter(i => i.SeriesName === 'Halves').map(i => i.MediaSources[0].Path.slice(-9, -4)), differs({ jellyfin: ['part1'], peebee: ['part1', 'part2'] }))
    const e = first('Dash Show'), low = e.MediaSources[1], show = await api.item(e.SeriesId); assert.equal(show.UserData.UnplayedItemCount, 2); assert.deepEqual(low.MediaStreams.filter(t => t.Type === 'Subtitle').map(t => t.Language), ['eng'])
    assert.deepEqual((await sources(e.Id, { MediaSourceId: low.Id })).map(m => m.Id), [low.Id]); assert.equal(+(await api.call('HEAD', `/Videos/${low.Id}/stream?static=true`)).headers.get('content-length'), readFileSync(short).length)
    await api.watched(low.Id); assert.equal((await api.state(e.Id)).Played, true); assert.equal((await api.item(e.SeriesId)).UserData.UnplayedItemCount, 1); assert.deepEqual((await api.get(`/Shows/NextUp?userId=${api.userId}&seriesId=${e.SeriesId}`)).json.Items.map(i => i.IndexNumber), [2])
    await api.del('/Library/VirtualFolders?name=Takes')
  })
  test('DIFF-777 DIFF-778 versions named in other ways', async () => {
    assert.deepEqual(all.filter(i => i.Name.startsWith('Space')).map(i => called(i.MediaSources)).sort(), differs({ jellyfin: [['Space (2004)'], ['Space (2004) Extended']], peebee: [['Space (2004)', 'Extended']] }))
    assert.deepEqual(called(film('Large').MediaSources), differs({ jellyfin: ['1080p', '4K'], peebee: ['4K', '1080p'] }))
  })
})

describe('scanning music', 60000, ({ test, before, after }) => {
  before(signedIn)
  after(async () => { await api.del('/Library/VirtualFolders?name=Music') })
  test('MUSIC-1 MUSIC-2 MUSIC-3 MUSIC-4 DIFF-790 scanning, playing and reading lyrics from original songs', async () => {
    const types = ['MusicArtist', 'MusicAlbum', 'Audio', 'MusicVideo']
    const dir = join(tmp, 'music'), album = join(dir, 'Copper Finch', 'Low Water')
    cpSync(join(MEDIA, 'music'), dir, { recursive: true })
    writeFileSync(join(album, '01.lrc'), '[ti:Sand Flats]\n[00:02.00][00:03.50]Harbor light\n[00:00.00]Waterline\n[00:02.50]\n[00:05.01]A small boat\n')
    writeFileSync(join(album, '01.txt'), 'Plain fallback')
    writeFileSync(join(dir, 'Reed Trio', 'Night Train', '01.txt'), 'Small echoes\r\n\r\nUnder a bridge \r\n')
    const r = await api.post('/Library/VirtualFolders?name=Music&collectionType=music&refreshLibrary=false', {
      LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: dir }],
        TypeOptions: types.map(Type => ({ Type, MetadataFetchers: [], ImageFetchers: [] })) }
    })
    assert.equal(r.status, 204)
    const list = async type => (await api.items(`recursive=true&includeItemTypes=${type}&fields=ParentId,Genres`)).Items
    await scan(api, 'the four songs', async () => {
      const songs = await list('Audio')
      return songs.length === 4 && songs.every(i => i.RunTimeTicks > 0)
    })
    const artists = await list('MusicArtist'), albums = await list('MusicAlbum'), songs = await list('Audio')
    assert.deepEqual(artists.map(i => i.Name).sort(), ['Copper Finch', 'Reed Trio'])
    assert.deepEqual(albums.map(i => i.Name).sort(), ['Low Water', 'Night Train', 'Wind Map'])
    assert.deepEqual(songs.map(i => i.Name).sort(), ['East Wind', 'Platform Six', 'Sand Flats', 'The Ferry'])
    for (const song of songs) {
      const album = albums.find(i => i.Id === song.ParentId)
      assert.equal(song.MediaType, 'Audio')
      assert.equal(song.AlbumId, album.Id)
      assert.equal(song.Album, album.Name)
      assert.equal(song.AlbumArtist, artists.find(i => i.Id === album.ParentId).Name)
    }
    const low = albums.find(i => i.Name === 'Low Water'), guest = songs.find(i => i.Name === 'The Ferry')
    assert.equal(low.RunTimeTicks, 160000000)
    assert.deepEqual(low.Artists.slice().sort(), ['Copper Finch', 'Reed Trio'])
    const link = Name => ({ Name, Id: artists.find(i => i.Name === Name).Id })
    for (const item of [...albums, ...songs]) {
      assert.deepEqual(item.AlbumArtists, [link(item.AlbumArtist)])
      assert.deepEqual(item.ArtistItems.slice().sort((a, b) => a.Name.localeCompare(b.Name)), item.Artists.slice().sort().map(link))
    }
    assert.deepEqual(guest.Artists, ['Reed Trio'])
    assert.equal(guest.AlbumArtist, 'Copper Finch')
    assert.equal(guest.IndexNumber, 2)
    assert.equal(guest.ProductionYear, 2017)
    assert.deepEqual(guest.Genres, ['Folk'])
    for (const [song, format, type, path] of [
      [guest, 'flac', 'audio/flac', ['Copper Finch', 'Low Water', '02.flac']],
      [songs.find(i => i.Name === 'East Wind'), 'mp3', 'audio/mpeg', ['Copper Finch', 'Wind Map', '01.mp3']]
    ]) {
      const info = '/Items/' + song.Id + '/PlaybackInfo?userId=' + api.userId
      const ask = (codecs, extra = {}) => api.post(info, {
        DeviceProfile: { DirectPlayProfiles: [{ Type: 'Audio', Container: codecs, AudioCodec: codecs }] }, ...extra
      })
      const r = await ask('mp3,flac')
      assert.equal(r.status, 200)
      const [src] = r.json.MediaSources
      assert.deepEqual([src.Id, src.Container, src.SupportsDirectPlay, src.SupportsDirectStream, src.SupportsTranscoding],
        [song.Id, format, true, true, false])
      assert.deepEqual(src.MediaStreams.map(t => [t.Type, t.Codec]), [['Audio', format]])
      assert.equal((await ask('aac')).json.MediaSources[0].SupportsDirectPlay, false)
      assert.equal((await ask('mp3,flac', { EnableDirectPlay: false })).json.MediaSources[0].SupportsDirectPlay, false)

      const root = '/Audio/' + song.Id
      const bytes = readFileSync(join(MEDIA, 'music', ...path))
      const full = await api.get(root + '/stream.' + format + '?static=true')
      assert.equal(full.status, 200)
      assert.equal(full.type, type)
      assert.deepEqual(full.buf, bytes)
      const options = { headers: { Range: 'bytes=5-36' } }
      const part = await api.get(root + '/universal?container=mp3%7Cmp3,flac%7Cflac', options)
      assert.equal(part.status, 206)
      assert.equal(part.type, type)
      assert.equal(part.headers.get('content-range'), `bytes 5-36/${bytes.length}`)
      assert.deepEqual(part.buf, bytes.subarray(5, 37))
      const anon = await api.anon().get(root + '/stream?static=true', { ...options, anonymous: true })
      assert.equal(anon.status, differs({ jellyfin: 206, peebee: 401 }))
    }
    const lyrics = item => '/Audio/' + item.Id + '/Lyrics'
    const timed = await api.get(lyrics(songs.find(i => i.Name === 'Sand Flats')))
    assert.equal(timed.status, 200)
    assert.deepEqual(timed.json.Lyrics, [
      ['Waterline', 0], ['Harbor light', 20000000], ['', 25000000],
      ['Harbor light', 35000000], ['A small boat', 50100000]
    ].map(([Text, Start]) => ({ Text, Start, Cues: [] })))
    const plainSong = songs.find(i => i.Name === 'Platform Six')
    const plain = await api.get(lyrics(plainSong))
    assert.equal(plain.status, 200)
    assert.deepEqual(plain.json.Lyrics, ['Small echoes', '', 'Under a bridge', ''].map(Text => ({ Text })))
    assert.equal((await api.get(lyrics(songs.find(i => i.Name === 'East Wind')))).status, 404)
    assert.equal((await api.anon().get(lyrics(plainSong), { anonymous: true })).status, 401)
  })
})

describe('the tracks to start with', 60000, ({ test, before, after }) => {
  const dir = join(tmp, 'tongues'), srt = '1\n00:00:01,000 --> 00:00:03,000\nx\n', id = {}; let usual
  // `*` is default and `!` forced. The last part are files beside the film.
  const films = { 'Both (2001)': ['eng* fre', 'eng fre', ''], 'Dubbed (2002)': ['jpn eng*', 'eng eng! fre! fre', ''], 'Plain (2003)': ['ger fre', 'ger', ''], 'Marked (2004)': ['jpn*', 'fre! eng* fre', ''], 'Beside (2005)': ['eng', 'fre* eng', '.de .en .fr .fr.forced'], 'Signs (2006)': ['eng', 'fre eng', '.fr.forced'] }
  const set = (c, a = api) => a.post(`/Users/Configuration?userId=${a.userId}`, { ...usual, ...c })
  const first = async (n, a = api, body = {}) => { const m = (await a.post(`/Items/${id[n]}/PlaybackInfo?userId=${a.userId}`, { MediaSourceId: id[n], ...body })).json.MediaSources[0]; return [m.DefaultAudioStreamIndex, m.DefaultSubtitleStreamIndex ?? null] }
  const says = async (c, want) => { assert.equal((await set(c)).status, 204); for (const [n, w] of Object.entries(want)) assert.deepEqual(await first(n), w, `${n} ${JSON.stringify(c)}`) }
  const chose = async (n, AudioStreamIndex, SubtitleStreamIndex) => { assert.equal((await api.post('/Sessions/Playing/Progress', { ItemId: id[n], MediaSourceId: id[n], PositionTicks: 1e7, PlaySessionId: 'e2e', CanSeek: true, PlayMethod: 'DirectPlay', AudioStreamIndex, SubtitleStreamIndex })).status, 204); if (TARGET === 'jellyfin') await sleep(200) }
  before(async () => {
    await filled(); const one = join(tmp, 'one.srt'); writeFileSync(one, srt)
    for (const [name, [sounds, texts, files]] of Object.entries(films)) {
      const A = sounds.split(' '), S = texts.split(' '), flags = t => [t.includes('*') && 'default', t.includes('!') && 'forced'].filter(Boolean).join('+') || '0'; mkdirSync(join(dir, name), { recursive: true })
      const each = (kind, list) => list.flatMap((t, i) => [`-metadata:s:${kind}:${i}`, `language=${t.slice(0, 3)}`, `-disposition:${kind}:${i}`, flags(t)])
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file('A Green Sea (2005)'), '-i', one, '-map', '0:v', ...A.flatMap(() => ['-map', '0:a']), ...S.flatMap(() => ['-map', '1:s']), '-c', 'copy', ...each('a', A), ...each('s', S), '-default_mode', 'passthrough', join(dir, name, `${name}.mkv`)])
      for (const f of files.split(' ').filter(Boolean)) writeFileSync(join(dir, name, `${name}${f}.srt`), srt)
    }
    assert.equal((await addLibrary(api, 'Tongues', 'movies', dir)).status, 204); usual = (await api.get('/Users/Me')).json.Configuration
    await scan(api, 'the films with many tracks', async () => { for (const i of (await api.movies()).Items) if (i.RunTimeTicks > 0) id[plain(i.Name)] = i.Id; return Object.keys(films).every(n => id[plain(n)]) }); if (TARGET === 'jellyfin') await sleep(1000)
  })
  after(async () => { await set({}); await api.del('/Library/VirtualFolders?name=Tongues'); for (const u of (await api.get('/Users')).json) if (u.Name === 'Tongue') await api.del(`/Users/${u.Id}`) })
  test('TRACK-1 DIFF-772 settings are kept', async () => {
    const mine = async () => (await api.get('/Users/Me')).json.Configuration, library = (await api.get('/UserViews')).json.Items[0].Id
    // Every one is changed, so that none can be forgotten.
    const want = { ...Object.fromEntries(Object.entries(usual).map(([k, v]) => [k, typeof v === 'boolean' ? !v : Array.isArray(v) ? [library] : v])), SubtitleMode: 'Smart', SubtitleLanguagePreference: 'fre', AudioLanguagePreference: 'eng' }
    assert.equal((await set(want)).status, 204); assert.deepEqual(await mine(), want)
    for (const bad of [{ SubtitleMode: 'Whatever' }, { PlayDefaultAudioTrack: 'yes' }]) assert.equal((await set(bad)).status, 400)
    assert.deepEqual(await mine(), want); assert.equal((await api.post('/Users/Configuration', { SubtitleMode: 'Always' })).status, 204); assert.deepEqual(await mine(), { ...usual, SubtitleMode: 'Always' })
    assert.equal((await api.post(`/Users/${api.userId}/Configuration`, {})).status, 204); assert.deepEqual(await mine(), usual)
    await api.post('/Users/New', { Name: 'Tongue', Password: 'tongue' }); const other = await new Api(server.url).as('e2e-tongue', 'Tongue', 'tongue')
    assert.equal((await other.post(`/Users/Configuration?userId=${api.userId}`, {})).status, 403); assert.equal((await api.post(`/Users/Configuration?userId=${other.userId}`, usual)).status, differs({ jellyfin: 204, peebee: 403 }))
    assert.equal((await api.call('POST', '/Users/Configuration', {}, { anonymous: true })).status, 401)
  })
  test('TRACK-2 the sound', async () => {
    const sound = async (c, want) => { await set(c); for (const [n, w] of Object.entries(want)) assert.equal((await first(n))[0], w, `${n} ${JSON.stringify(c)}`) }
    await sound({}, { Both: 1, Dubbed: 2, Plain: 1 }); await sound({ AudioLanguagePreference: 'fre' }, { Both: 1, Dubbed: 2, Plain: 2 })
    for (const AudioLanguagePreference of ['fre', 'fra']) await sound({ AudioLanguagePreference, PlayDefaultAudioTrack: false }, { Both: 2, Dubbed: 2, Plain: 2 })
    await sound({ AudioLanguagePreference: 'jpn', PlayDefaultAudioTrack: false }, { Both: 1, Dubbed: 1, Plain: 1 })
  })
  test('TRACK-3 TRACK-4 the subtitle', async () => {
    await says({}, { Both: [1, null], Dubbed: [2, 4], Plain: [1, null], Marked: [1, 3], Beside: [5, 0] })
    await says({ SubtitleLanguagePreference: 'fre' }, { Both: [1, null], Dubbed: [2, 5], Marked: [1, 3], Beside: [5, 3] })
    await says({ SubtitleMode: 'None', SubtitleLanguagePreference: 'eng' }, { Both: [1, null], Dubbed: [2, null], Marked: [1, null], Beside: [5, null] })
    await says({ SubtitleMode: 'OnlyForced' }, { Both: [1, null], Dubbed: [2, 4], Marked: [1, 2], Beside: [5, 2] })
    await says({ SubtitleMode: 'OnlyForced', SubtitleLanguagePreference: 'eng' }, { Dubbed: [2, 4], Marked: [1, null], Beside: [5, null] })
    await says({ SubtitleMode: 'Always' }, { Both: [1, 3], Dubbed: [2, 3], Plain: [1, 3], Marked: [1, 3], Beside: [5, 0] })
    await says({ SubtitleMode: 'Always', SubtitleLanguagePreference: 'fre' }, { Both: [1, 4], Dubbed: [2, 6], Plain: [1, null], Marked: [1, 4], Beside: [5, 3] })
    await says({ SubtitleMode: 'Smart', SubtitleLanguagePreference: 'eng' }, { Both: [1, null], Dubbed: [2, 4], Plain: [1, null], Marked: [1, 3], Beside: [5, null] })
    const i = await api.item(id.Marked); assert.deepEqual([i.MediaSources[0].DefaultAudioStreamIndex, i.MediaSources[0].DefaultSubtitleStreamIndex], [1, 3])
  })
  test('DIFF-770 all the words for someone who does not follow the sound', async () => {
    await set({ SubtitleMode: 'Smart', SubtitleLanguagePreference: 'fre' }); assert.deepEqual(await first('Beside'), [5, 3]); assert.deepEqual(await first('Signs'), [2, differs({ jellyfin: 0, peebee: 3 })])
  })
  test('TRACK-5 what was chosen last', async () => {
    await set({}); await chose('Both', 2, 4); assert.deepEqual(await first('Both'), [2, 4]); assert.deepEqual(await first('Dubbed'), [2, 4])
    const i = await api.item(id.Both); assert.deepEqual([i.MediaSources[0].DefaultAudioStreamIndex, i.MediaSources[0].DefaultSubtitleStreamIndex], [2, 4])
    const other = await new Api(server.url).as('e2e-tongue', 'Tongue', 'tongue'); assert.deepEqual(await first('Both', other), [1, null])
    await set({ RememberAudioSelections: false }); assert.deepEqual(await first('Both'), [1, 4]); await set({ RememberSubtitleSelections: false }); assert.deepEqual(await first('Both'), [2, null])
    await set({ SubtitleMode: 'None' }); assert.deepEqual(await first('Both'), [2, null]); await set({ SubtitleMode: 'Always' }); await chose('Both', 2, -1); assert.deepEqual(await first('Both'), [2, -1])
    await api.report('/Progress', id.Both, 2); assert.deepEqual(await first('Both'), [2, -1], 'a report without tracks'); await set({ RememberAudioSelections: false, RememberSubtitleSelections: false }); await chose('Both', 2, 4); await set({}); assert.deepEqual(await first('Both'), [1, null], 'chosen while it is off')
  })
  test('DIFF-773 remembering one of the two', async () => {
    for (const [c, want] of [[{ RememberAudioSelections: false }, [1, 4]], [{ RememberSubtitleSelections: false }, [2, null]]]) { await set(c); await chose('Both', 2, 4); await set({}); assert.deepEqual(await first('Both'), differs({ jellyfin: [1, null], peebee: want })) }
  })
  test('TRACK-6 TRACK-7 what an app asks for', async () => {
    await set({}); const DeviceProfile = BROWSER, HLS_ONLY = { ...BROWSER, DirectPlayProfiles: [] }, one = { Type: 'VideoAudio', Conditions: [{ Condition: 'Equals', Property: 'IsSecondaryAudio', Value: 'false', IsRequired: false }] }
    assert.deepEqual(await first('Plain', api, { DeviceProfile, AudioStreamIndex: 2, SubtitleStreamIndex: 3 }), [2, 3]); assert.deepEqual(await first('Plain', api, { DeviceProfile, AudioStreamIndex: 77 }), [1, null])
    const way = async (n, device, AudioStreamIndex) => { const m = (await api.post(`/Items/${id[n]}/PlaybackInfo?userId=${api.userId}`, { MediaSourceId: id[n], AudioStreamIndex, DeviceProfile: device })).json.MediaSources[0]; return m.TranscodingUrl ? +/AudioStreamIndex=(\d+)/.exec(m.TranscodingUrl)[1] : m.SupportsDirectPlay }
    assert.equal(await way('Dubbed', HLS_ONLY), 2); assert.equal(await way('Plain', HLS_ONLY, 2), 2); await set({ AudioLanguagePreference: 'fre' }); assert.equal(await way('Plain', HLS_ONLY), 2); await set({})
    const file = { ...BROWSER, DirectPlayProfiles: [{ Type: 'Video', Container: 'mkv' }] }, first_only = { ...file, CodecProfiles: [one] }
    assert.deepEqual([await way('Plain', file, 1), await way('Plain', file, 2), await way('Plain', first_only, 1), await way('Plain', first_only, 2)], [true, true, true, 2])
  })
  test('DIFF-771 a subtitle file that comes later', async () => {
    await set({}); await chose('Both', 2, 4); const f = join(dir, 'Both (2001)/Both (2001).de.srt'); writeFileSync(f, srt)
    await scan(api, 'the new subtitle', async () => (await api.item(id.Both)).MediaStreams.length === 6); assert.deepEqual(await first('Both'), differs({ jellyfin: [2, 4], peebee: [3, 5] }))
  })
})

describe('keeping sign-ins secret', 60000, ({ test, before }) => {
  before(filled)
  test('AUTH-12 no sign-in or password in the log or in a program\'s arguments', async () => {
    const a = await api.as('auth-12'); await new Api(server.url, 'auth-12b').signIn(USER, 'wrong-secret-Pass')
    const film = await a.movie('Long Drift'), profile = { DirectPlayProfiles: [], TranscodingProfiles: [{ Type: 'Video', Container: 'ts', Protocol: 'hls', VideoCodec: 'h264', AudioCodec: 'aac' }] }
    // Copying the two streams can finish before we get to read FFmpeg's arguments.
    const r = await a.post(`/Items/${film.Id}/PlaybackInfo`, { MaxStreamingBitrate: 300000, AllowVideoStreamCopy: false, DeviceProfile: profile }), at = r.json.MediaSources[0].TranscodingUrl.replace('master', 'main')
    const list = await a.get(at), piece = list.text.split('\n').find(l => l && !l.startsWith('#')); assert.equal((await a.get(new URL(piece, server.url + at).href.slice(server.url.length))).status, 200)
    for (const p of ['/Items/not-an-id', '/No/Such/Thing', `/Items/${NOWHERE}`]) await a.get(`${p}?ApiKey=${a.token}`, { anonymous: true })
    // Everybody on the computer can read these. Only the server and what it starts: whoever runs the tests may have typed a password.
    const all = readdirSync('/proc').filter(d => /^\d+$/.test(d)).map(d => { try { return readFileSync(`/proc/${d}/cmdline`, 'utf8') } catch { return '' } }).filter(c => /^[^\0]*(ffmpeg|ffprobe|peebee|jellyfin)\0/.test(c))
    assert.ok(all.some(c => c.includes('ffmpeg') && c.includes('Long Drift')), 'ffmpeg is at work')
    for (const secret of [a.token, PASS, 'wrong-secret-Pass']) { assert.ok(!all.some(c => c.includes(secret))); assert.ok(!server.log.includes(secret)) }
    await a.post('/Sessions/Logout')
  })
  test('DIFF-1184 who may read the database', async () => {
    const files = readdirSync(server.dir, { recursive: true }).filter(f => /\.db(-wal|-shm)?$/.test(f)); assert.ok(files.length)
    assert.equal(files.some(f => statSync(join(server.dir, f)).mode & 0o077), differs({ jellyfin: true, peebee: false }), `${files}`)
  })
})

describe('watch state', 60000, ({ test, before }) => {
  let long, red, views
  before(async () => { await filled(); views = (await api.get('/UserViews')).json.Items; long = (await api.movie('Long Drift')).Id; red = (await api.movie('Red Tide')).Id })
  const reset = async () => { for (const id of [long, red, ...(await api.episodes()).map(e => e.Id)]) await api.watched(id, false) }
  const resumable = async () => names((await api.get(`/UserItems/Resume?userId=${api.userId}`)).json)
  const nextUp = async () => (await api.get(`/Shows/NextUp?userId=${api.userId}`)).json.Items.map(e => [e.ParentIndexNumber, e.IndexNumber])
  const T = (id, fn) => test(id, async () => { await reset(); await fn(); await reset() })

  T('WATCH-1 marking watched sticks and clears the resume point', async () => {
    await api.watchTo(long, 100)
    assert.equal((await api.watched(long)).json.Played, true)
    let s = await api.state(long); assert.deepEqual([s.Played, s.PlaybackPositionTicks], [true, 0])
    assert.ok(names(await api.movies('filters=IsPlayed')).includes('Long Drift'))
    await api.watched(long, false); s = await api.state(long); assert.deepEqual([s.Played, s.PlaybackPositionTicks], [false, 0])
  })
  T('WATCH-1 marking a show marks its episodes', async () => {
    await api.watched((await api.show()).Id)
    assert.deepEqual((await api.episodes()).map(e => e.UserData.Played), [true, true, true])
  })
  T('WATCH-1220 DIFF-1220 setting what is kept about an item', async () => {
    const set = (id, body) => api.post(`/UserItems/${id}/UserData?userId=${api.userId}`, body), now = async () => { const s = await api.state(long); return [s.Played, s.PlaybackPositionTicks / 1e7, s.PlayCount, s.IsFavorite] }
    await api.watched(long, false); await api.watchTo(long, 100); const plays = (await api.state(long)).PlayCount; await api.watched(long)
    // As it was before it was marked.
    const r = await set(long, { Played: false, PlaybackPositionTicks: 100e7 }); assert.equal(r.status, 200); assert.deepEqual([r.json.Played, r.json.PlaybackPositionTicks], [false, 100e7])
    assert.deepEqual(await now(), [false, 100, plays, false]); assert.deepEqual(names((await api.get(`/UserItems/Resume?userId=${api.userId}`)).json), ['Long Drift'])
    await set(long, { IsFavorite: true }); await set(long, { PlayCount: 3 }); await set(long, {}); await set(long, { Played: null }); assert.deepEqual(await now(), [false, 100, 3, true])
    await set(long, { LastPlayedDate: '2020-01-02T03:04:05Z', IsFavorite: false }); assert.match((await api.state(long)).LastPlayedDate, /^2020-01-02T03:04:05/)
    // Under 5%, which a player's report would drop.
    await set(long, { PlaybackPositionTicks: 2e7 }); assert.deepEqual(await now(), [false, 2, 3, false])
    for (const at of [-5e7, 9999e7]) assert.equal((await set(long, { PlaybackPositionTicks: at })).status, differs({ jellyfin: 200, peebee: 400 }))
    await set(long, { PlaybackPositionTicks: 2e7 }); assert.equal((await set(long, { Played: 'yes' })).status, 400); assert.deepEqual(await now(), [false, 2, 3, false])
    const show = (await api.show()).Id; await set(show, { Played: true, IsFavorite: true }); assert.deepEqual((await api.episodes()).map(e => e.UserData.Played), [false, false, false]); assert.equal((await api.state(show)).IsFavorite, true)
    await set(show, { IsFavorite: false }); await set(long, { PlaybackPositionTicks: 0 }); assert.equal((await set(NOWHERE, {})).status, 404)
  })
  T('WATCH-2 favourites', async () => {
    assert.equal((await api.favourite(red)).json.IsFavorite, true)
    assert.deepEqual(names(await api.items('recursive=true&filters=IsFavorite')), ['Red Tide'])
    await api.favourite(red, false); assert.equal((await api.state(red)).IsFavorite, false)
    assert.deepEqual([await api.favourite(NOWHERE), await api.favourite(NOWHERE, false), await api.watched(NOWHERE), await api.watched(NOWHERE, false)].map(r => r.status), [404, 404, 404, 404])
  })
  T('WATCH-3 where a long film is stopped decides what is kept', async () => {
    for (const [at, pos, played] of [[10, 0, false], [19, 0, false], [21, 21, false], [100, 100, false], [359, 359, false], [361, 0, true], [399, 0, true]]) {
      await api.watched(long, false)
      const s = await api.watchTo(long, at); assert.deepEqual([s.PlaybackPositionTicks / 1e7, s.Played], [pos, played], `stopped at ${at} of 400 s`)
    }
  })
  test('PROTO-1 PROTO-2 our own protocol is off until somebody turns it on, and only our apps hear of it', { skip: TARGET !== 'peebee' }, async () => {
    const s = await Server.fresh()
    try {
      await finishSetup(s.url); const admin = await new Api(s.url).as('proto'), at = '/Peebee/Protocol'
      assert.equal((await admin.post('/Users/New', { Name: 'ann', Password: 'Reef-Pass' })).status, 200); const ann = await new Api(s.url).as('anns', 'ann', 'Reef-Pass')
      const as = (client, who = ann, path = '/UserViews') => who.get(path, { headers: { Authorization: `MediaBrowser Client="${client}", Device="node", DeviceId="${who.device}", Version="1", Token="${who.token}"` } })
      const says = r => [r.status, r.text, ...[...r.headers].filter(([k]) => k !== 'date').map(h => h.join(': '))], told = r => r.headers.get('peebee-protocol')
      const set = On => admin.post(at, { On }), OURS = ['Peebee', 'Peebee Web'], OTHERS = ['Jellyfin Web', 'Jellyfin Android', 'e2e', '', 'Not Peebee']
      const before = says(await as('Jellyfin Web')); for (const c of [...OURS, ...OTHERS]) assert.deepEqual(says(await as(c)), before, c)
      assert.deepEqual((await admin.get(at)).json, { On: false, Version: 1 }); assert.equal((await set(true)).status, 204); assert.deepEqual((await admin.get(at)).json, { On: true, Version: 1 })
      const tried = async () => {
        for (const c of OURS) { const r = await as(c); assert.equal(told(r), '1', c); assert.deepEqual(says(r).filter(h => h !== 'peebee-protocol: 1'), before, c) }
        for (const c of OTHERS) assert.deepEqual(says(await as(c)), before, c)
        // Nobody hears of it without a sign-in, or anywhere else.
        const stranger = { device: 'x', token: '0'.repeat(32), get: (p, o) => admin.anon().get(p, o) }, refused = await as('Peebee', stranger); assert.deepEqual([refused.status, told(refused)], [401, null])
        for (const p of ['/System/Info/Public', '/System/Info', '/Items', '/Users/Me']) assert.equal(told(await as('Peebee', ann, p)), null, p)
      }
      await tried(); await s.restart(); assert.equal((await admin.get(at)).json.On, true); await tried()
      // What makes no sense changes nothing.
      for (const b of [{}, { On: 'yes' }, { On: null }, [], 7]) assert.equal((await admin.post(at, b)).status, 400, JSON.stringify(b)); assert.equal((await admin.get(at)).json.On, true)
      assert.equal((await set(false)).status, 204); for (const c of [...OURS, ...OTHERS]) assert.deepEqual(says(await as(c)), before, c)
    } finally { await s.close() }
  })
  test('PROTO-3 PROTO-4 a socket that speaks our own protocol, and the ticket for it', { skip: TARGET !== 'peebee' }, async () => {
    const s = await Server.fresh(), open = []
    try {
      await finishSetup(s.url); const admin = await new Api(s.url).as('proto'), set = On => admin.post('/Peebee/Protocol', { On })
      const { json: { Id } } = await admin.post('/Users/New', { Name: 'ann', Password: 'Reef-Pass' }), ann = await new Api(s.url).as('anns', 'ann', 'Reef-Pass')
      // Somebody who may only see some libraries is asked of every ID in an address whether it is one of theirs.
      const { json: { Policy } } = await admin.get(`/Users/${Id}`); assert.equal((await admin.post(`/Users/${Id}/Policy`, { ...Policy, EnableAllFolders: false, EnabledFolders: [] })).status, 204)
      /// What a socket is told: which protocol it speaks, or the status of the refusal.
      const socket = (query, words = 'peebee.1', headers = {}) => new Promise((yes, no) => {
        const r = request(`${s.url}/socket${query}`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': 13, 'sec-websocket-key': randomBytes(16).toString('base64'), ...words && { 'sec-websocket-protocol': words }, ...headers } })
        r.on('response', a => { a.resume(); yes({ status: a.statusCode }) }); r.on('error', no); r.end()
        r.on('upgrade', (a, line, first) => { const me = { says: a.headers['sec-websocket-protocol'] ?? '', heard: Buffer.from(first), over: false, line }; open.push(line); line.on('data', d => { me.heard = Buffer.concat([me.heard, d]) }); line.on('error', () => {}); line.on('close', () => { me.over = true }); line.on('end', () => { me.over = true }); yes(me) })
      })
      const ticket = async who => { const r = await who.post('/Peebee/Ticket'); assert.equal(r.status, 200); assert.match(r.json.Ticket, /^t[0-9a-f]{32}$/); return `?ticket=${r.json.Ticket}` }, jellyfins = w => until('its first words', () => /ForceKeepAlive/.test(w.heard), 2000)
      // Off: no tickets, and Jellyfin's socket whatever is asked for.
      for (const who of [admin, ann]) assert.equal((await who.post('/Peebee/Ticket')).status, 404); assert.equal((await socket(`?ticket=t${'0'.repeat(32)}`)).status, 401)
      const off = await socket(`?ApiKey=${ann.token}`); assert.equal(off.says, ''); await jellyfins(off)
      assert.equal((await set(true)).status, 204); assert.equal((await admin.anon().post('/Peebee/Ticket')).status, 401)
      // The key of a script is nobody's, so it gets no ticket, and it doesn't turn this off.
      assert.equal((await admin.post('/Auth/Keys?app=script')).status, 204); const key = new Api(s.url, 'script', (await admin.get('/Auth/Keys')).json.Items[0].AccessToken)
      assert.deepEqual([(await key.post('/Peebee/Ticket')).status, (await key.post('/Peebee/Protocol', { On: false })).status, (await admin.get('/Peebee/Protocol')).json.On], [400, 400, true])
      // On: once, and only for this.
      const first = await ticket(ann), a = await socket(first, 'x, peebee.1'); assert.equal(a.says, 'peebee.1'); assert.equal((await socket(first)).status, 401, 'used twice')
      for (const path of ['/Users/Me', '/UserViews', '/Items', '/socket']) { const t = await ticket(ann); assert.equal((await admin.anon().get(path + t)).status, 401, path) }
      const plain = await ticket(ann); assert.equal((await socket(plain, '')).status, 401, "not for Jellyfin's socket")
      // It counts instead of any other sign-in, and a wrong one isn't helped by a right one beside it.
      assert.equal((await socket(`?ticket=t${'0'.repeat(32)}&ApiKey=${admin.token}`)).status, 401); assert.equal((await socket('?ticket=', undefined, { authorization: deviceHeader('proto', admin.token) })).status, 401)
      // Our Linux app sends its sign-in as with any call. Without the word the socket is Jellyfin's.
      const linux = await socket('', undefined, { authorization: deviceHeader('proto', admin.token) }); assert.equal(linux.says, 'peebee.1'); const other = await socket(`?ApiKey=${admin.token}`, 'peebee.2'); assert.equal(other.says, ''); await jellyfins(other)
      // The fifth takes the place of the first, and nobody else's.
      const theirs = await ticket(admin), five = []; for (let i = 0; i < 5; i++) five.push(await ticket(ann)); assert.equal((await socket(five[0])).status, 401); const last = await socket(five[4]), hers = await socket(theirs); assert.deepEqual([last.says, hers.says], ['peebee.1', 'peebee.1'])
      // A ticket of a sign-in that is over opens nothing, and its sockets end. Nobody else's do.
      const late = await ticket(ann); assert.equal((await ann.post('/Sessions/Logout')).status, 204); assert.equal((await socket(late)).status, 401); await until('her sockets to end', () => a.over && last.over, 3000); assert.ok(!hers.over && !linux.over)
      // One that may not sign in any more, or not from here, gets no further with a ticket than without.
      const again = await new Api(s.url).as('anns', 'ann', 'Reef-Pass'), barred = await ticket(again); assert.equal((await admin.post(`/Users/${Id}/Policy`, { ...Policy, IsDisabled: true })).status, 204); assert.ok([401, 403].includes((await socket(barred)).status))
      // Ours heard nothing in Jellyfin's words. Off, they end, and the others stay.
      const kept = await ticket(admin); assert.equal((await set(false)).status, 204); await until('ours to end', () => hers.over && linux.over, 3000); assert.ok(!other.over); for (const w of [a, last, hers, linux]) assert.doesNotMatch(w.heard.toString(), /MessageType/)
      assert.equal((await socket(kept)).status, 401)
    } finally { for (const l of open) l.destroy(); await s.close() }
  })
  test('SYS-740 SYS-741 SYS-742 SYS-743 DIFF-740 DIFF-741 DIFF-742 DIFF-745 the settings', async () => {
    const at = '/System/Configuration', stranger = api.anon(), read = async (path = at) => (await api.get(path)).json, save = (body, path = at) => api.post(path, body), usual = await read(), status = async p => (await p).status
    assert.equal((await api.post('/Users/New', { Name: 'reader', Password: 'reader-Pass' })).status, 200); const reader = await api.as('reader', 'reader', 'reader-Pass')
    try {
      assert.deepEqual([await status(stranger.get(at)), await status(reader.get(at)), await status(reader.post(at, usual)), await status(api.get(`${at}/nonsense`)), await status(save({}, `${at}/nonsense`))], [401, 200, 403, 404, differs({ jellyfin: 500, peebee: 404 })])
      // What a client in Kotlin or Swift stops without.
      for (const [k, v] of Object.entries({ MinResumePct: 5, MaxResumePct: 90, MinResumeDurationSeconds: 300, UICulture: 'en-US', PreferredMetadataLanguage: 'en', IsStartupWizardCompleted: true })) assert.equal(usual[k], v, k)
      assert.equal(await status(save({ ...usual, ServerName: 'The "Reef"', UICulture: 'de', Whale: 1 })), 204); let now = await read(); assert.deepEqual([now.ServerName, now.UICulture, now.Whale], ['The "Reef"', 'de', undefined])
      assert.equal((await stranger.get('/System/Info/Public', { anonymous: true })).json.ServerName, 'The "Reef"')
      assert.equal(await status(save({ MinResumePct: 'many' })), 400); assert.equal(await status(save([])), 400); assert.equal((await read()).ServerName, 'The "Reef"')
      if (TARGET === 'peebee') assert.equal(await status(save({ ...usual, MinResumePct: 200 })), 400)
      // Where a film can be resumed: Long Drift is 400 s long.
      const film = await api.movie('Long Drift'), stop = async s => { await api.watched(film.Id, false); await api.watchTo(film.Id, s); const w = await api.state(film.Id); return [w.PlaybackPositionTicks / 1e7, w.Played] }
      await save({ ...usual, MinResumePct: 20, MaxResumePct: 95 }); assert.deepEqual([await stop(40), await stop(100), await stop(370)], [[0, false], [100, false], [370, false]])
      await save({ ...usual, MinResumeDurationSeconds: 500 }); assert.deepEqual(await stop(200), [0, differs({ jellyfin: true, peebee: false })]); await api.watched(film.Id, false)
      // What is left out goes back to the usual.
      assert.equal(await status(save({ ServerName: 'Kelp' })), 204); now = await read(); assert.deepEqual([now.ServerName, now.UICulture, now.MinResumeDurationSeconds], ['Kelp', 'en-US', 300])
      assert.equal((await stranger.get('/System/Info/Public', { anonymous: true })).json.StartupWizardCompleted, differs({ jellyfin: false, peebee: true }))
      await save(usual)
      assert.equal(await status(save({ UseFileCreationTimeForDateAdded: false }, `${at}/metadata`)), 204); assert.deepEqual(await read(`${at}/Metadata`), { UseFileCreationTimeForDateAdded: false }); await save({}, `${at}/metadata`); assert.deepEqual(await read(`${at}/metadata`), { UseFileCreationTimeForDateAdded: true })
      assert.equal((await read(`${at}/encoding`)).H264Crf, 23); const net = await read(`${at}/network`); assert.equal(net.InternalHttpPort, server.port); assert.equal(await status(save({ ...net, IgnoreVirtualInterfaces: false }, `${at}/network`)), differs({ jellyfin: 204, peebee: 400 })); if (TARGET === 'jellyfin') await save(net, `${at}/network`)
      // Before anyone signs in.
      assert.equal(await status(reader.post(`${at}/Branding`, { CustomCss: '' })), 403); assert.equal(await status(save({ LoginDisclaimer: 'Hello <b>', CustomCss: 'body { color: red }' }, `${at}/Branding`)), 204)
      const look = (await stranger.get('/Branding/Configuration', { anonymous: true })).json; assert.deepEqual([look.LoginDisclaimer, look.CustomCss, look.SplashscreenEnabled], ['Hello <b>', 'body { color: red }', false])
      for (const css of ['/Branding/Css', '/Branding/Css.css']) { const r = await stranger.get(css, { anonymous: true }); assert.equal(r.text, 'body { color: red }'); assert.match(r.headers.get('content-type'), /^text\/css/) }
    } finally { await save(usual); await save({}, `${at}/Branding`); await api.del(`/Users/${reader.userId}`) }
  })
  test('SYS-746 SYS-747 SYS-748 DIFF-746 DIFF-747 the scan as a task', async () => {
    const T = '/ScheduledTasks', id = '7738148ffcd07979c7ceb148e06b3aed', one = async () => (await api.get(`${T}/${id}`)).json, status = async p => (await p).status, idle = () => until('the end of the scan', async () => (await one()).State === 'Idle', 20000)
    const heard = [], socket = new WebSocket(`${server.url.replace('http', 'ws')}/socket?ApiKey=${api.token}&deviceId=${api.device}`); socket.onmessage = m => { const { MessageType, Data } = JSON.parse(m.data); if (MessageType === 'ScheduledTasksInfo') heard.push(Data.find(t => t.Id === id).State) }
    await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no }); socket.send('{"MessageType":"ScheduledTasksInfoStart","Data":"0,1000"}')
    try {
      await idle(); const all = (await api.get(`${T}?isHidden=false`)).json, scanning = all.find(t => t.Key === 'RefreshLibrary'); assert.equal(all.length, differs({ jellyfin: 18, peebee: 1 }));
      const { LastExecutionResult: last, ...rest } = await one(); assert.deepEqual(rest, { Name: 'Scan Media Library', State: 'Idle', Id: id, Triggers: [{ Type: 'IntervalTrigger', IntervalTicks: 432000000000 }], Description: 'Scans your media library for new files and refreshes metadata.', Category: 'Library', IsHidden: false, Key: 'RefreshLibrary' }); assert.deepEqual(scanning, { ...rest, LastExecutionResult: last })
      assert.deepEqual([last.Status, last.Name, last.Key, last.Id], ['Completed', rest.Name, rest.Key, id]); assert.ok(Date.parse(last.StartTimeUtc) <= Date.parse(last.EndTimeUtc) && Date.now() - Date.parse(last.EndTimeUtc) < 600000)
      heard.length = 0; assert.equal(await status(api.post(`${T}/Running/${id}`)), 204)
      await until('a new result', async () => { const t = await one(); return t.State === 'Idle' && t.LastExecutionResult.StartTimeUtc > last.StartTimeUtc }, 20000); await until('word of it', () => heard.includes('Running') && heard.at(-1) === 'Idle', 5000)
      for (const [call, nobody] of [[api.post(`${T}/Running/${NOWHERE}`), 404], [api.del(`${T}/Running/${NOWHERE}`), 404], [api.get(`${T}/${NOWHERE}`), 404], [api.post(`${T}/${NOWHERE}/Triggers`, []), 404], [api.del(`${T}/Running/${id}`), differs({ jellyfin: 500, peebee: 204 })]]) assert.equal(await status(call), nobody)
      // When it runs.
      const set = async t => [await status(api.post(`${T}/${id}/Triggers`, t)), (await one()).Triggers], plan = [{ Type: 'DailyTrigger', TimeOfDayTicks: 72000000000 }, { Type: 'WeeklyTrigger', TimeOfDayTicks: 0, DayOfWeek: 'Sunday', MaxRuntimeTicks: 36000000000 }, { Type: 'IntervalTrigger', IntervalTicks: 9000000000 }, { Type: 'StartupTrigger' }]
      assert.deepEqual(await set(plan), [204, plan]); for (const bad of [[{ Type: 'Moon' }], [{ Type: 'IntervalTrigger' }], [{ Type: 'DailyTrigger' }], {}]) assert.deepEqual(await set(bad), [400, plan]); assert.deepEqual(await set([]), [204, []])
    } finally { await api.post(`${T}/${id}/Triggers`, [{ Type: 'IntervalTrigger', IntervalTicks: 432000000000 }]); socket.close() }
  })
  test('SYS-7400 SYS-7401 SYS-7402 what happened, and the log', async () => {
    const E = '/System/ActivityLog/Entries', all = async (q = '') => (await api.get(E + q)).json, last = (await all('?limit=1')).Items[0]?.Id ?? 0, film = await api.movie('Long Drift'), [episode] = await api.episodes()
    const secret = 'turtle-Pass', made = (await api.post('/Users/New', { Name: 'turtle', Password: secret })).json, stranger = api.anon('beach'); await stranger.signIn('turtle', 'wrong-turtle-Pass'); await stranger.signIn('my-secret-in-the-wrong-box', 'x')
    const t = await api.anon('beach').as('beach', 'turtle', secret); for (const i of [film, episode]) { await t.report('', i.Id, 0); await t.report('/Progress', i.Id, 2); await t.report('/Stopped', i.Id, 3) }
    await t.get(`/Items/${film.Id}/Download`, { headers: { Range: 'bytes=0-9' } }); await t.post('/Sessions/Logout'); await api.del(`/Users/${made.Id}`)
    const news = await until('all of it', async () => { const l = (await all()).Items.filter(i => i.Id > last && /turtle/.test(i.Name)); return l.length >= 12 && l }), of = i => [i.Type, i.Name.replace(/ \(\d{4}\)/, ''), i.Severity, i.UserId === made.Id, i.ItemId ?? ''], happened = news.map(of)
    const show = `Fin Tales - ${episode.Name}`, expected = [
      ['UserCreated', 'User turtle has been created', 'Information', true, ''], ['UserPasswordChanged', 'Password has been changed for user turtle', 'Information', true, ''], ['AuthenticationFailed', 'Failed login attempt from turtle', 'Error', false, ''],
      ['SessionStarted', 'turtle is online from node', 'Information', true, ''], ['AuthenticationSucceeded', 'turtle successfully authenticated', 'Information', true, ''],
      ['VideoPlayback', 'turtle is playing Long Drift on node', 'Information', true, film.Id], ['VideoPlaybackStopped', 'turtle has finished playing Long Drift on node', 'Information', true, film.Id], ['VideoPlayback', `turtle is playing ${show} on node`, 'Information', true, episode.Id], ['VideoPlaybackStopped', `turtle has finished playing ${show} on node`, 'Information', true, episode.Id],
      ['UserDownloadingContent', 'turtle is downloading Long Drift', 'Information', true, film.Id], ['SessionEnded', 'turtle has disconnected from node', 'Information', true, ''], ['UserDeleted', 'User turtle has been deleted', 'Information', false, '']]
    assert.deepEqual(happened.map(String).sort(), expected.map(String).sort()); assert.equal(happened[0][0], 'UserDeleted'); assert.deepEqual(['AuthenticationFailed', 'UserDownloadingContent'].map(k => news.find(i => i.Type === k).ShortOverview), ['IP address: 127.0.0.1', 'App: e2e, Device: node']); assert.ok(Math.abs(Date.now() - Date.parse(news[0].Date)) < 60000)
    // Searching, sorting and reading in parts.
    const total = (await all()).TotalRecordCount, count = async q => (await all(q)).TotalRecordCount
    assert.deepEqual([await count('?type=UserDeleted&name=TURTLE'), await count('?severity=Error&name=turtle'), await count('?maxDate=2020-01-01'), await count(`?minDate=${new Date(Date.now() + 60000).toISOString()}`), await count('?hasUserId=true') + await count('?hasUserId=false')], [1, 1, 0, 0, total])
    const part = await all('?startIndex=2&limit=3'); assert.deepEqual([part.Items.length, part.StartIndex, part.TotalRecordCount], [3, 2, total]); assert.deepEqual(part.Items, (await all()).Items.slice(2, 5)); assert.ok(await count(`?username=${USER}`) > 0)
    const names = (await all('?sortBy=Type&sortOrder=Ascending')).Items.map(i => i.Type); assert.deepEqual(names, [...names].sort()); assert.equal((await api.get(`${E}?sortBy=Moon`)).status, 400)
    const logs = (await api.get('/System/Logs')).json, log = await api.get(`/System/Logs/Log?name=${logs[0].Name}`); assert.match(logs[0].Name, /^log_\d{8}\.log$/); assert.ok(logs[0].Size > 0 && log.text.length > 0); assert.match(log.headers.get('content-type'), /^text\/plain/)
    for (const [name, code] of [['', 400], ['none.log', 404], ['../peebee.db', 404], ['%2Fetc%2Fpasswd', 404]]) assert.equal((await api.get(`/System/Logs/Log?name=${name}`)).status, code)
    if (TARGET === 'peebee') { assert.match(log.text, /^\[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\] peebee: http:/m); assert.equal(statSync(join(server.dir, 'log')).mode & 0o077, 0) }
    for (const text of [JSON.stringify(await all()), ...(TARGET === 'peebee' ? [log.text] : [])]) for (const no of [secret, 'wrong-turtle-Pass', 'wrong-box', t.token, api.token]) assert.ok(!text.includes(no), no)
  })
  test('SYS-2900 SYS-2901 a report to send along with a fault', { skip: TARGET !== 'peebee' }, async () => {
    // The log is full of names, also of ones that look like our own words.
    const today = join(server.dir, 'log', (await api.get('/System/Logs')).json[0].Name), say = (...lines) => appendFileSync(today, lines.map(l => `[2026-12-26 10:20:30] ${l}\n`).join(''))
    say('peebee: could not read /srv/Zebra Papers/a: Permission denied.mkv: Invalid data found when processing input', 'peebee: could not read /srv/Zebra Papers/b.mkv: Invalid data found when processing input', 'peebee: /srv/Zebra Papers: Permission denied', 'peebee: Zebra Papers went wrong',
      'peebee: everybody waited 1234 ms for GET items/*/images', 'peebee: everybody waited 250 ms for GET zebra/papers', 'peebee: everybody waited 7 Zebra Papers', '  /srv/Zebra Papers')
    const run = (...args) => spawnSync(server.command()[0], args, { encoding: 'utf8', timeout: 20000 }), { status, stdout, stderr } = run('--data', server.dir, '--report'); assert.equal(status, 0, stderr)
    for (const what of [/^Peebee \d+\.\d+\.\d+, build [0-9a-f]{12}$/m, /^ffmpeg version /m, /^Running: for .*, \d+ MB of memory/m, /^Data: \S+, \d+ GB free$/m, /^Library of movies: .*\S+$/m, /^In them: .*\d+ Movie/m, /^2 x could not read \(Invalid data found when processing input\)$/m, /^1 x a file or folder \(Permission denied\)$/m, /^2 x something else$/m, /^[1-9]\d* x started$/m,
      /^2026-12-26 10:20:30 +1234 ms, GET items$/m, /^2026-12-26 10:20:30 +250 ms, another call$/m]) assert.match(stdout, what)
    const { Items } = await api.items('recursive=true&fields=Path'), folders = (await api.get('/Library/VirtualFolders')).json, users = (await api.get('/Users')).json, devices = (await api.get('/Devices')).json.Items
    const secret = ['Zebra', 'zebra', server.dir, api.token, '127.0.0.1', hostname(), `:${server.port}`, ...Items.flatMap(i => [i.Name, i.Path]), ...folders.flatMap(f => [...f.Locations]), ...users.map(u => u.Name), ...devices.flatMap(d => [d.Name, d.Id])].filter(Boolean)
    assert.ok(secret.length > 20, `${secret.length}`); for (const s of secret) assert.ok(!stdout.includes(s), `${s} is in the report:\n${stdout}`)
    // A folder without a server is no reason to make one.
    const none = join(tmp, 'no-server'); assert.equal(run('--data', none, '--report').status, 1); assert.ok(!existsSync(none))
  })
  test('AUTH-720 AUTH-721 AUTH-722 AUTH-723 DIFF-720 devices, who is here and what they play', async () => {
    const made = (await api.post('/Users/New', { Name: 'ray', Password: 'ray-Pass' })).json, on = d => api.anon(d).as(d, 'ray', 'ray-Pass'), status = async p => (await p).status, film = await api.movie('Long Drift')
    const phone = await on('ray phone'), tv = await on('ray tv'), shared = await api.as('ray tv'), devices = async () => (await api.get('/Devices')).json, here = async (id, who = api) => (await who.get(`/Sessions?deviceId=${encodeURIComponent(id)}`)).json
    try {
      const all = await devices(), one = all.Items.find(d => d.Id === 'ray phone'); assert.equal(all.TotalRecordCount, all.Items.length); assert.equal(all.Items.filter(d => d.Id === 'ray tv').length, 2)
      const { DateLastActivity, ...rest } = one; assert.ok(Math.abs(Date.now() - Date.parse(DateLastActivity)) < 60000)
      assert.deepEqual(rest, { Name: 'node', Id: 'ray phone', LastUserName: 'ray', AppName: 'e2e', AppVersion: '1.0.0', LastUserId: made.Id, Capabilities: { PlayableMediaTypes: [], SupportedCommands: [], SupportsMediaControl: false, SupportsPersistentIdentifier: true } })
      const dates = all.Items.map(d => Date.parse(d.DateLastActivity)); assert.deepEqual(dates, [...dates].sort((a, b) => b - a)); assert.ok(!JSON.stringify(all).includes(phone.token))
      // A name of its own.
      const O = '/Devices/Options?id='; assert.deepEqual([await status(api.get(`${O}ray phone`)), await status(api.post(`${O}ray phone`, { CustomName: 'Kitchen' })), await status(api.get('/Devices/Info?id=none')), await status(api.get('/Devices/Info')), await status(api.post(`${O}none`, { CustomName: 'x' }))], [404, 204, 404, 400, differs({ jellyfin: 204, peebee: 404 })])
      assert.equal((await api.get(`${O}ray phone`)).json.CustomName, 'Kitchen'); assert.equal((await api.get('/Devices/Info?id=ray phone')).json.CustomName, 'Kitchen')
      // Who is here.
      const [s] = await here('ray phone'); assert.deepEqual([s.UserName, s.UserId, s.Client, s.DeviceName, s.HasCustomDeviceName, s.RemoteEndPoint, s.IsActive, s.NowPlayingItem, s.PlayState.IsPaused], ['ray', made.Id, 'e2e', 'Kitchen', true, '127.0.0.1', true, undefined, false])
      assert.deepEqual((await phone.get('/Sessions')).json.map(x => x.DeviceId).sort(), ['ray phone', 'ray tv']); assert.ok((await api.get('/Sessions?activeWithinSeconds=960')).json.some(x => x.UserName === 'ray')); assert.deepEqual((await phone.get('/Sessions')).json.filter(x => x.UserName !== 'ray'), [])
      await phone.report('', film.Id, 0); await phone.report('/Progress', film.Id, 20); let [p] = await here('ray phone')
      assert.deepEqual([p.NowPlayingItem.Id, p.NowPlayingItem.RunTimeTicks, p.NowPlayingItem.UserData, p.PlayState.PositionTicks, p.PlayState.PlayMethod, p.PlayState.MediaSourceId, p.PlayState.CanSeek], [film.Id, film.RunTimeTicks, undefined, 2e8, 'DirectPlay', film.Id, true]); assert.ok(p.NowPlayingItem.MediaStreams.length > 1)
      await until('the film to go on', async () => (await here('ray phone'))[0].PlayState.PositionTicks > 2e8, 5000)
      await phone.post('/Sessions/Playing/Progress', { ItemId: film.Id, MediaSourceId: film.Id, PositionTicks: 3e8, IsPaused: true, IsMuted: true, VolumeLevel: 40, AudioStreamIndex: 1, CanSeek: true, PlayMethod: 'DirectPlay' }); [p] = await here('ray phone')
      assert.deepEqual([p.PlayState.PositionTicks, p.PlayState.IsPaused, p.PlayState.IsMuted, p.PlayState.VolumeLevel, p.PlayState.AudioStreamIndex, !!p.LastPausedDate], [3e8, true, true, 40, 1, true])
      await phone.report('/Stopped', film.Id, 30); [p] = await here('ray phone'); assert.deepEqual([p.NowPlayingItem, p.PlayState.PositionTicks], [undefined, undefined])
      assert.equal(await status(phone.post('/Sessions/Capabilities/Full', { PlayableMediaTypes: ['Video'], SupportedCommands: ['Play', 'DisplayMessage'], SupportsMediaControl: true })), 204); [p] = await here('ray phone')
      assert.deepEqual([p.PlayableMediaTypes, p.SupportedCommands, p.Capabilities.SupportsMediaControl, p.Capabilities.SupportedCommands], [['Video'], ['Play', 'DisplayMessage'], true, ['Play', 'DisplayMessage']])
      // Ending it.
      const socket = new WebSocket(`${server.url.replace('http', 'ws')}/socket?ApiKey=${phone.token}&deviceId=ray%20phone`), closed = new Promise(ok => { socket.onclose = () => ok(true) }); await new Promise((ok, no) => { socket.onopen = ok; socket.onerror = no })
      assert.deepEqual([await status(phone.del('/Devices?id=ray phone')), await status(api.del('/Devices?id=ray phone')), await status(phone.get('/Users/Me')), await status(tv.get('/Users/Me')), await status(api.del('/Devices?id=ray phone'))], [403, 204, 401, 200, 400]); assert.ok(await Promise.race([closed, sleep(5000)])); assert.deepEqual(await here('ray phone'), [])
      assert.equal(await status(api.del('/Devices?id=ray tv')), 204); assert.deepEqual([await status(tv.get('/Users/Me')), await status(shared.get('/Users/Me'))], [401, 401]); assert.ok(!(await devices()).Items.some(d => d.Id.startsWith('ray ')))
    } finally { await api.del(`/Users/${made.Id}`) }
  })
  test('AUTH-724 AUTH-725 DIFF-721 DIFF-722 keys for scripts', async () => {
    const K = '/Auth/Keys', status = async p => (await p).status, list = async () => (await api.get(K)).json, mine = l => l.Items.filter(i => i.AppName.startsWith('Reef ')), film = await api.movie('Long Drift')
    const devices = async () => [(await api.get('/Devices')).json.TotalRecordCount, (await api.get('/Users')).json.length], before = await devices()
    assert.deepEqual([await status(api.post(`${K}?app=Reef%20script`)), await status(api.post(`${K}?app=Reef%20other`)), await status(api.post(K)), await status(api.post(`${K}?app=`))], [204, 204, 400, 400])
    const all = await list(), [one, two] = mine(all); assert.equal(all.TotalRecordCount, all.Items.length); assert.deepEqual([one.AppName, two.AppName, one.UserId, one.DeviceId], ['Reef script', 'Reef other', '0'.repeat(32), '']); assert.match(one.AccessToken, /^[0-9a-f]{32}$/); assert.notEqual(one.AccessToken, two.AccessToken); assert.ok(Math.abs(Date.now() - Date.parse(one.DateCreated)) < 60000)
    const by = async (method, path, body, headers = { Authorization: `MediaBrowser Token="${one.AccessToken}"` }) => { const r = await fetch(server.url + path, { method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }), text = await r.text(); return { status: r.status, json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : undefined } }
    // The two ways to send it, and what it may do.
    assert.ok((await by('GET', '/Users')).json.some(u => u.Name === USER)); assert.equal((await by('GET', `/Users?ApiKey=${one.AccessToken}`, undefined, {})).status, 200); assert.equal((await by('GET', '/Users', undefined, { 'X-Emby-Token': one.AccessToken })).status, 401)
    for (const p of ['/System/Info', '/System/Configuration', K, '/Devices', '/Sessions', '/ScheduledTasks', '/System/ActivityLog/Entries', '/Library/VirtualFolders', '/Items/Counts', '/System/Info/Storage', `/Users/${api.userId}`, '/Items?recursive=true&includeItemTypes=Movie']) assert.equal((await by('GET', p)).status, 200, p)
    if (TARGET === 'peebee') assert.ok((await by('GET', '/Items?recursive=true&includeItemTypes=Movie')).json.Items.some(i => i.Id === film.Id)); assert.equal((await by('GET', `/Videos/${film.Id}/stream?static=true`)).status, 200); assert.equal((await by('POST', '/Library/Refresh')).status, 204)
    const made = (await by('POST', '/Users/New', { Name: 'ghost', Password: 'ghost-Pass' })).json; assert.equal((await by('POST', `/Users/Password?userId=${made.Id}`, { NewPw: 'other-Pass' })).status, 204); assert.equal((await api.anon('g').signIn('ghost', 'other-Pass')).status, 200); assert.equal((await by('DELETE', `/Users/${made.Id}`)).status, 204)
    // What belongs to somebody.
    const theirs = async p => (await by('GET', p)).status; for (const p of [`/Items?recursive=true&userId=${api.userId}`, `/UserViews?userId=${api.userId}`, `/Shows/NextUp?userId=${api.userId}`]) assert.equal(await theirs(p), differs({ jellyfin: 200, peebee: 403 }), p)
    for (const p of ['/Users/Me', '/UserViews', '/Items/Latest', '/Shows/NextUp', '/UserItems/Resume']) assert.equal(await theirs(p), 400, p); assert.equal(await theirs('/DisplayPreferences/x?client=y'), differs({ jellyfin: 500, peebee: 400 })); assert.equal((await by('POST', `/UserPlayedItems/${film.Id}`)).status, 400)
    assert.deepEqual(await devices(), before)
    // Taking it away.
    assert.equal(await status(api.del(`${K}/${one.AccessToken}`)), 204); assert.equal((await by('GET', '/Users')).status, 401); assert.equal(await status(api.del(`${K}/${one.AccessToken}`)), 204); assert.deepEqual(mine(await list()).map(i => i.AppName), ['Reef other']); await api.del(`${K}/${two.AccessToken}`)
  })
  test('AUTH-726 AUTH-727 AUTH-728 DIFF-723 DIFF-724 DIFF-725 DIFF-726 signing in with a code', async () => {
    const Q = '/QuickConnect', IN = '/Users/AuthenticateWithQuickConnect', made = (await api.post('/Users/New', { Name: 'uma', Password: 'uma-Pass' })).json, phone = await api.anon('uma phone').as('uma phone', 'uma', 'uma-Pass'), tv = api.anon('uma tv')
    const ask = async () => (await tv.post(`${Q}/Initiate`)).json, state = s => tv.get(`${Q}/Connect?secret=${s.Secret}`), confirm = async (s, who = phone, more = '') => (await who.post(`${Q}/Authorize?code=${s.Code}${more}`)).status, enter = s => tv.post(IN, { Secret: s.Secret })
    try {
      assert.equal((await tv.get(`${Q}/Enabled`)).json, true)
      const one = await ask(), other = await ask(); assert.match(one.Code, /^\d{6}$/); assert.notEqual(one.Code, other.Code); assert.ok(one.Secret.length >= 32); assert.ok(Math.abs(Date.now() - Date.parse(one.DateAdded)) < 60000)
      assert.deepEqual([one.Authenticated, one.DeviceId, one.DeviceName, one.AppName, one.AppVersion], [false, 'uma tv', 'node', 'e2e', '1.0.0']); assert.equal((await fetch(`${server.url}${Q}/Initiate`, { method: 'POST' })).status, 400)
      // Nobody has confirmed it.
      assert.deepEqual([(await state(one)).json.Authenticated, (await enter(one)).status, await confirm(one, tv), await confirm({ Code: '000000' }), await confirm({ Code: '' })], [false, 404, 401, 404, 400])
      assert.deepEqual([(await state({ Secret: 'x' })).status, (await tv.get(`${Q}/Connect`)).status, (await tv.post(IN, { Secret: 'x' })).status, (await tv.post(IN, {})).status, await confirm(one, phone, `&userId=${api.userId}`)], [404, 400, 404, 400, 403])
      // Somebody has.
      assert.equal(await confirm(one), 200); assert.equal(await confirm(one), differs({ jellyfin: 500, peebee: 409 })); assert.deepEqual([(await state(one)).json.Authenticated, (await state(other)).json.Authenticated], [true, false])
      const r = await enter(one), signed = new Api(server.url, 'uma tv', r.json.AccessToken, made.Id); assert.deepEqual([r.status, r.json.User.Name, r.json.SessionInfo.DeviceId, (await signed.get('/Users/Me')).json.Id], [200, 'uma', 'uma tv', made.Id])
      assert.equal((await enter(one)).status, differs({ jellyfin: 200, peebee: 404 })); assert.ok((await api.get('/Devices')).json.Items.some(d => d.Id === 'uma tv' && d.LastUserName === 'uma')); assert.ok((await api.get('/System/ActivityLog/Entries?limit=10')).json.Items.some(e => e.Type === 'AuthenticationSucceeded' && e.UserId === made.Id))
      assert.equal(await confirm(other, api, `&userId=${made.Id}`), differs({ jellyfin: 200, peebee: 403 }))
      // Switched off: first all of it, then the user.
      const usual = (await api.get('/System/Configuration')).json, late = await ask(); assert.equal(await confirm(late), 200)
      try {
        assert.equal((await api.post('/System/Configuration', { ...usual, QuickConnectAvailable: false })).status, 204); assert.equal((await tv.get(`${Q}/Enabled`)).json, false)
        assert.deepEqual([(await tv.post(`${Q}/Initiate`)).status, (await state(late)).status, await confirm(late), (await enter(late)).status], [401, 401, 401, 401])
      } finally { await api.post('/System/Configuration', usual) }
      await api.post(`/Users/${made.Id}/Policy`, { ...made.Policy, IsDisabled: true }); assert.equal((await enter(late)).status, differs({ jellyfin: 200, peebee: 403 }))
    } finally { await api.del(`/Users/${made.Id}`) }
  })
  T('WATCH-4 short videos have no resume point', async () => {
    for (const [at, played] of [[0.5, false], [19, true]]) {
      await api.watched(red, false)
      const s = await api.watchTo(red, at); assert.deepEqual([s.PlaybackPositionTicks, s.Played], [0, played], `stopped at ${at} of 20 s`)
    }
  })
  T('DIFF-10 stopping a short video part-way', async () => {
    const s = await api.watchTo(red, 10); assert.deepEqual([s.PlaybackPositionTicks, s.Played], [0, differs({ jellyfin: true, peebee: false })])
  })
  T('DIFF-14 progress from before the start', async () => {
    await api.report('', long, 0); await api.report('/Progress', long, 100)
    assert.equal((await api.report('/Progress', long, -5)).status, differs({ jellyfin: 204, peebee: 400 }))
    assert.equal((await api.state(long)).PlaybackPositionTicks / 1e7, differs({ jellyfin: -5, peebee: 100 }))
    await api.report('/Stopped', long, 0)
  })
  T('BROWSE-18 sorting by what was played', async () => {
    const blue = (await api.movie('Blue Reef')).Id, sorted = async q => names(await api.items(`recursive=true&includeItemTypes=Movie&${q}`)), rest = ['Deep Trench', 'A Green Sea']
    for (const m of (await api.movies()).Items) await api.watched(m.Id, false)
    // Well apart on Jellyfin, in case it only saves whole seconds.
    const apart = TARGET === 'jellyfin' ? 1100 : 20
    // Stopped so early that it isn't watched, on either server.
    await api.watchTo(blue, 0.3); await api.watchTo(blue, 0.3); await sleep(apart); await api.watchTo(long, 100); await sleep(apart); await api.watchTo(red, 19)
    assert.deepEqual(await sorted('sortBy=PlayCount&sortOrder=Descending'), ['Blue Reef', 'Long Drift', 'Red Tide', ...rest])
    assert.deepEqual(await sorted('sortBy=DatePlayed&sortOrder=Descending'), ['Red Tide', 'Long Drift', 'Blue Reef', ...rest])
    assert.deepEqual(await sorted('sortBy=DatePlayed'), [...rest, 'Blue Reef', 'Long Drift', 'Red Tide'])
    assert.deepEqual((await sorted('sortBy=IsPlayed&sortOrder=Descending'))[0], 'Red Tide'); assert.deepEqual((await sorted('sortBy=IsUnplayed&sortOrder=Ascending'))[0], 'Red Tide')
    await api.watched(blue, false)
  })
  T('DIFF-15 stopping without a position', async () => {
    await api.report('', long, 0)
    assert.equal((await api.post('/Sessions/Playing/Stopped', { ItemId: long, MediaSourceId: long, PlaySessionId: 'e2e' })).status, 204)
    await sleep(300); const s = await api.state(long)
    assert.deepEqual([s.Played, s.PlaybackPositionTicks, s.PlayCount], [true, 0, differs({ jellyfin: 2, peebee: 1 })])
  })
  T('DIFF-12 changes made at the same moment are all kept', async () => {
    let lost = 0
    for (let i = 0; i < 100; i++) {
      await api.watched(red, false); await api.favourite(red, false)
      const r = await Promise.all([api.watched(red), api.favourite(red)]), s = await api.state(red)
      if (!s.Played || !s.IsFavorite || r.some(x => x.status !== 200)) lost++
    }
    await api.favourite(red, false)
    if (TARGET === 'peebee') assert.equal(lost, 0, `${lost} of 100 were lost or failed`)
  })
  T('WATCH-5 progress is saved while playing', async () => {
    await api.report('', long, 0); await api.report('/Progress', long, 150)
    await until('the position', async () => (await api.state(long)).PlaybackPositionTicks === 150e7, 5000)
    await api.report('/Stopped', long, 150)
  })
  T('WATCH-6 continue watching lists what can be resumed', async () => {
    assert.deepEqual(await resumable(), [])
    await api.watchTo(long, 100); assert.deepEqual(await resumable(), ['Long Drift'])
    await api.watchTo(long, 399); assert.deepEqual(await resumable(), [])
  })
  T('BROWSE-1133 files or folders only, and a search in what to go on with', async () => {
    const kinds = async f => [...new Set((await api.items(`recursive=true&includeItemTypes=Movie,Series,Season,Episode&filters=${f}`)).Items.map(i => i.Type))].sort()
    assert.deepEqual([await kinds('IsNotFolder'), await kinds('IsFolder')], [['Episode', 'Movie'], ['Season', 'Series']])
    await api.watchTo(long, 100); const found = async q => names((await api.get(`/UserItems/Resume?userId=${api.userId}&mediaTypes=Video&searchTerm=${q}`)).json); assert.deepEqual([await found('drift'), await found('tide')], [['Long Drift'], []]); await api.watched(long, false)
  })
  T('WATCH-7 each play counts once', async () => {
    assert.equal((await api.watchTo(long, 100)).PlayCount, 1); assert.equal((await api.watchTo(long, 200)).PlayCount, 2)
  })
  T('WATCH-8 rewatching keeps it watched', async () => {
    await api.watched(long); const s = await api.watchTo(long, 100)
    assert.deepEqual([s.Played, s.PlaybackPositionTicks / 1e7], [true, 100])
  })
  T('WATCH-10 what to go on with, by library and kind', async () => {
    const [movies, shows] = ['Movies', 'Shows'].map(n => views.find(v => v.Name === n).Id), find = async p => names((await api.get(`${p}&userId=${api.userId}`)).json)
    await api.watchTo(long, 100)
    for (const [q, want] of [[`parentId=${movies}`, ['Long Drift']], [`parentId=${shows}`, []], ['includeItemTypes=Movie', ['Long Drift']], ['includeItemTypes=Episode', []], ['excludeItemTypes=Movie', []]]) assert.deepEqual(await find(`/UserItems/Resume?${q}`), want, q)
    await api.watched((await api.episodes())[0].Id)
    for (const [id, want] of [[shows, ['Fin Tales S01E02']], [movies, []]]) assert.deepEqual(await find(`/Shows/NextUp?parentId=${id}`), want)
  })
  test('WATCH-9 reports need a sign-in', async () => {
    for (const k of ['', '/Progress', '/Stopped']) assert.equal((await api.anon().report(k, long, 100)).status, 401)
  })
  T('SHOW-3 shows count what is left to watch', async () => {
    const show = (await api.show()).Id, left = async () => { const s = await api.state(show); return [s.UnplayedItemCount, s.Played] }
    assert.deepEqual(await left(), [3, false])
    const e = await api.episodes(); await api.watched(e[0].Id); assert.deepEqual(await left(), [2, false])
    await api.watched(e[1].Id); await api.watched(e[2].Id); assert.deepEqual(await left(), [0, true])
  })
  T('BROWSE-1130 DIFF-1133 suggestions', async () => {
    const some = async q => { const r = await api.get(`/Items/Suggestions?userId=${api.userId}${q}`); assert.equal(r.status, 200); return r.json.Items }, kinds = l => [...new Set(l.map(i => i.Type))].sort(), all = async q => (await api.items(`recursive=true&includeItemTypes=${q}`)).Items.length
    const films = await some('&type=Movie'); assert.deepEqual([kinds(films), films.length], [['Movie'], await all('Movie')]); assert.equal((await some('&type=Movie&limit=2')).length, 2)
    assert.deepEqual(kinds(await some('&mediaType=Video')), ['Episode', 'Movie']); assert.deepEqual(kinds(await some('')).filter(k => k !== 'Folder' && k !== 'CollectionFolder'), differs({ jellyfin: ['Episode', 'Movie', 'Season', 'Series'], peebee: ['Movie', 'Series'] }))
    const orders = new Set(); for (let i = 0; i < 12; i++) orders.add(names({ Items: await some('&type=Movie') }).join()); assert.ok(orders.size > 1, 'always the same order')
    assert.equal((await api.get(`/Users/${api.userId}/Suggestions?limit=1`)).json.Items.length, 1)
    assert.equal((await api.get(`/Users/${api.userId}/Items/${films[0].Id}/UserData`)).json.ItemId.replaceAll('-', ''), films[0].Id)
  })
  T('BROWSE-1131 BROWSE-1132 what an app asks for, and what it doesn\'t want', async () => {
    const lists = [`/Items?userId=${api.userId}&recursive=true&includeItemTypes=Movie`, `/Shows/${(await api.show()).Id}/Episodes?userId=${api.userId}`, `/Items/Latest?userId=${api.userId}&isPlayed=false`]
    for (const l of lists) for (const [on, n] of [['false', 0], ['true', 1]]) { const r = (await api.get(`${l}&enableUserData=${on}&fields=PlayAccess,Settings`)).json, items = r.Items ?? r; assert.ok(items.length); for (const i of items) assert.deepEqual([i.UserData ? 1 : 0, i.PlayAccess, i.LockData], [n, 'Full', false], `${l} ${on}`) }
    const [, second] = (await api.get(`/Shows/${(await api.show()).Id}/Seasons?userId=${api.userId}`)).json.Items; assert.deepEqual((await api.episodes(`season=1&seasonId=${second.Id}`)).map(i => i.ParentIndexNumber), [2])
    for (const [q, n] of [['isSpecialSeason=true', 0], ['isSpecialSeason=false', 2]]) assert.equal((await api.get(`/Shows/${(await api.show()).Id}/Seasons?userId=${api.userId}&${q}`)).json.Items.length, n, q)
  })
  T('BROWSE-24 what is new to this user', async () => {
    const latest = async (q = '') => (await api.get(`/Items/Latest?userId=${api.userId}${q}`)).json.map(i => `${i.Type} ${plain(i.Name)}`).sort(), e = await api.episodes(), films = ['Movie A Green Sea', 'Movie Blue Reef', 'Movie Deep Trench', 'Movie Long Drift'], red = (await api.movie('Red Tide')).Id
    // Apps write on a show's poster how many of its episodes are new, and say nothing of that when they ask for shows.
    const count = async (q = '') => (await api.get(`/Items/Latest?userId=${api.userId}${q}`)).json.find(i => i.Type === 'Series').ChildCount; assert.deepEqual([await count(), await count('&fields=ChildCount&includeItemTypes=Episode'), await count('&fields=ChildCount&includeItemTypes=Series')], [3, 3, 2])
    await api.watched(red); await api.watched(e[0].Id); assert.equal(await count(), 2); assert.deepEqual(await latest(), [...films, 'Series Fin Tales']); assert.deepEqual(await latest('&isPlayed=true'), ['Episode Fin Tales S01E01', 'Movie Red Tide'])
    assert.deepEqual(await latest('&groupItems=false'), ['Episode Fin Tales S01E02', 'Episode Fin Tales S02E01', ...films])
    await api.watched(e[1].Id); assert.deepEqual(await latest(), ['Episode Fin Tales S02E01', ...films]); await api.watched(e[2].Id); assert.deepEqual(await latest(), films); assert.deepEqual(await latest('&includeItemTypes=Series'), [])
    const settings = async on => assert.equal((await api.post(`/Users/Configuration?userId=${api.userId}`, { ...(await api.get('/Users/Me')).json.Configuration, HidePlayedInLatest: on })).status, 204)
    await settings(false); assert.deepEqual(await latest(), [...films, 'Movie Red Tide', 'Series Fin Tales']); await settings(true)
  })
  T('SHOW-4 next up follows the last episode watched', async () => {
    const e = await api.episodes()
    await api.watchTo(e[0].Id, 8); assert.deepEqual(await nextUp(), [[1, 2]])
    await api.watched(e[1].Id); assert.deepEqual(await nextUp(), [[2, 1]])
  })
  T('SHOW-5 next up skips unstarted and finished shows', async () => {
    assert.deepEqual(await nextUp(), [])
    await api.watched((await api.show()).Id); assert.deepEqual(await nextUp(), [])
  })
  T('SHOW-1130 DIFF-1134 DIFF-1135 a show that was only begun, and a season marked as a whole', async () => {
    const all = await api.episodes(), next = async () => names((await api.get(`/Shows/NextUp?userId=${api.userId}`)).json); for (const e of all) await api.watched(e.Id, false); assert.deepEqual(await next(), [])
    await api.report('', all[1].Id, 0); await until('the show', async () => (await next()).length === 1); assert.deepEqual(await next(), differs({ jellyfin: [all[0].Name], peebee: [all[1].Name] })); await api.watched(all[1].Id, false); assert.deepEqual(await next(), [])
    await api.watched(all[0].SeasonId); await api.favourite(all[0].Id); assert.equal((await api.state(all[0].Id)).Played, differs({ jellyfin: false, peebee: true }))
    await api.favourite(all[0].Id, false); for (const e of all) await api.watched(e.Id, false)
  })
})

describe('one app tells another what to do', 60000, ({ test, before, after }) => {
  before(filled)
  const ids = {}, status = async p => (await p).status, on = (d, n) => api.anon(d).as(d, n, `${n}-Pass1`), heard = []; let tv, phone, eve, bob, S, window
  // What the television hears, without what the server tells everybody.
  const open = async (w = tv, d = 'ann tv') => { const s = new WebSocket(`${server.url.replace('http', 'ws')}/socket?ApiKey=${w.token}&deviceId=${encodeURIComponent(d)}`); s.onmessage = m => { const v = JSON.parse(m.data); if (['Play', 'Playstate', 'GeneralCommand'].includes(v.MessageType)) heard.push(v) }; await new Promise((ok, no) => { s.onopen = ok; s.onerror = no }); return s }
  const session = async d => (await api.get(`/Sessions?deviceId=${encodeURIComponent(d)}`)).json[0], may = async (who, id) => (await who.get(`/Sessions?controllableByUserId=${id}`)).json.map(s => s.DeviceId)
  const tell = async (who, path, body) => { heard.length = 0; const r = await who.post(`${S}${path}`, body); assert.equal(r.status, 204, `${path}: ${r.status}`); await until(`${path} is heard`, () => heard.length); const [{ MessageType, MessageId, Data }] = heard; assert.match(MessageId, /^[0-9a-f]{32}$/); return [MessageType, Data] }
  before(async () => {
    for (const n of ['ann', 'bob', 'eve']) ids[n] = (await api.post('/Users/New', { Name: n, Password: `${n}-Pass1` })).json.Id
    const { Policy } = (await api.get(`/Users/${ids.eve}`)).json; assert.equal(Policy.EnableRemoteControlOfOtherUsers, false); assert.equal(await status(api.post(`/Users/${ids.eve}/Policy`, { ...Policy, EnableRemoteControlOfOtherUsers: true })), 204); assert.equal((await api.get(`/Users/${ids.eve}`)).json.Policy.EnableRemoteControlOfOtherUsers, true)
    tv = await on('ann tv', 'ann'); phone = await on('ann phone', 'ann'); bob = await on('bob phone', 'bob'); eve = await on('eve phone', 'eve'); S = `/Sessions/${(await session('ann tv')).Id}`
  })
  after(async () => { window?.close(); for (const id of Object.values(ids)) await api.del(`/Users/${id}`) })
  test('AUTH-729 AUTH-7202 which can be told, and by whom', async () => {
    const can = async () => { const s = await session('ann tv'); return [s.SupportsMediaControl, s.SupportsRemoteControl] }
    window = await open(); assert.deepEqual(await can(), [false, false]); assert.deepEqual(await may(phone, ids.ann), [])
    await tv.post('/Sessions/Capabilities/Full', { PlayableMediaTypes: ['Video'], SupportedCommands: ['DisplayMessage'], SupportsMediaControl: true })
    assert.deepEqual(await can(), [true, true]); assert.deepEqual([await may(phone, ids.ann), await may(bob, ids.bob), await may(eve, ids.eve), await may(api, api.userId)], [['ann tv'], [], ['ann tv'], ['ann tv']]); assert.equal(await status(bob.get(`/Sessions?controllableByUserId=${ids.ann}`)), 403)
    const film = await api.movie('Long Drift'), all = [['/Playing/Pause'], [`/Playing?playCommand=PlayNow&itemIds=${film.Id}`], ['/Command/Mute'], ['/Command', { Name: 'Mute' }], ['/System/GoHome'], ['/Message', { Text: 'x' }], [`/Viewing?itemType=Movie&itemId=${film.Id}&itemName=x`]]
    for (const [path, body] of all) { for (const who of [eve, api, phone, tv]) await tell(who, path, body); heard.length = 0; assert.equal(await status(bob.post(S + path, body)), 403, path); assert.equal(await status(phone.post(`/Sessions/${NOWHERE}${path}`, body)), 404, path); assert.equal(await status(api.anon().post(S + path, body)), 401, path) }
    await tell(phone, '/Playing/Stop'); assert.equal(heard.length, 1, 'something of what bob said was heard')
  })
  test('AUTH-7200 what to play', async () => {
    const films = (await api.items('recursive=true&includeItemTypes=Movie&sortBy=SortName')).Items.map(i => i.Id), eps = (await api.episodes()).map(e => e.Id), [first, second, third] = eps, { SeriesId, SeasonId } = (await api.episodes())[0], libraries = (await api.get(`/UserViews?userId=${api.userId}`)).json.Items, [film] = films
    const play = async (q, how = 'PlayNow', who = phone) => { const [kind, data] = await tell(who, `/Playing?playCommand=${how}&${q}`); assert.equal(kind, 'Play'); return data }, what = async (...a) => (await play(...a)).ItemIds
    assert.deepEqual(await play(`itemIds=${film}`), { ItemIds: [film], PlayCommand: 'PlayNow', ControllingUserId: ids.ann })
    assert.deepEqual(await play(`itemIds=${film},${first}&startPositionTicks=50000000&mediaSourceId=${film}&audioStreamIndex=1&subtitleStreamIndex=-1&startIndex=1`, 'playnext', eve), { ItemIds: [film, first], StartPositionTicks: 5e7, PlayCommand: 'PlayNext', ControllingUserId: ids.eve, SubtitleStreamIndex: -1, AudioStreamIndex: 1, MediaSourceId: film, StartIndex: 1 })
    assert.equal((await play(`itemIds=${film}`, 'PlayLast')).PlayCommand, 'PlayLast')
    for (const [of, want] of [[SeriesId, eps], [SeasonId, [first, second]], [libraries.find(l => l.CollectionType === 'movies').Id, films], [libraries.find(l => l.CollectionType === 'tvshows').Id, eps], [first, eps], [second, [second, third]], [`${second},${first}`, [second, first]], [`${film},${NOWHERE}`, [film]]]) assert.deepEqual(await what(`itemIds=${of}`), want, of)
    const { Configuration } = (await tv.get('/Users/Me')).json, set = on => tv.post(`/Users/Configuration?userId=${ids.ann}`, { ...Configuration, EnableNextEpisodeAutoPlay: on }); await set(false); assert.deepEqual(await what(`itemIds=${first}`), [first]); await set(true)
    // Two of six orders are none, so one of twenty that differs is certain enough.
    const mixed = []; for (let i = 0; i < 20; i++) { const d = await play(`itemIds=${SeriesId}`, 'PlayShuffle'); assert.equal(d.PlayCommand, 'PlayNow'); assert.deepEqual([...d.ItemIds].sort(), [...eps].sort()); mixed.push(d.ItemIds.join()) } assert.ok(new Set(mixed).size > 1, 'never mixed')
    for (const q of [`itemIds=${film}`, `playCommand=Dance&itemIds=${film}`, `playCommand=PlayNow&itemIds=${film}&startIndex=x`]) assert.equal(await status(phone.post(`${S}/Playing?${q}`)), 400, q)
    const { Policy } = (await api.get(`/Users/${ids.ann}`)).json, limit = more => api.post(`/Users/${ids.ann}/Policy`, { ...Policy, ...more }); await limit({ EnableMediaPlayback: false }); assert.equal(await status(phone.post(`${S}/Playing?playCommand=PlayNow&itemIds=${film}`)), 400); await limit({})
  })
  test('AUTH-7201 everything else', async () => {
    const film = await api.movie('Long Drift'), nobody = '0'.repeat(32), by = ids.ann
    for (const c of ['Stop', 'Pause', 'Unpause', 'NextTrack', 'PreviousTrack', 'Seek', 'Rewind', 'FastForward', 'PlayPause']) assert.deepEqual(await tell(phone, `/Playing/${c}`), ['Playstate', { Command: c, ControllingUserId: by }])
    assert.deepEqual(await tell(phone, `/Playing/seek?seekPositionTicks=1234567890&controllingUserId=${ids.ann}`), ['Playstate', { Command: 'Seek', SeekPositionTicks: 1234567890, ControllingUserId: by }])
    const general = (Name, Arguments = {}, ControllingUserId = by) => ['GeneralCommand', { Name, ControllingUserId, Arguments }]
    for (const [path, body, want] of [['/Command/Mute', undefined, general('Mute')], ['/Command/togglemute', undefined, general('ToggleMute')], ['/System/GoHome', undefined, general('GoHome')], ['/Command', { Name: 'VolumeUp' }, general('VolumeUp')], ['/Command', { Name: 'SetVolume', Arguments: { Volume: '40' }, ControllingUserId: ids.bob }, general('SetVolume', { Volume: '40' })],
      ['/Message', { Text: 'x' }, general('DisplayMessage', { Header: 'Message from Server', Text: 'x' }, nobody)], ['/Message', { Header: 'Hello', Text: 'é "q" \n 😀', TimeoutMs: 5000 }, general('DisplayMessage', { Header: 'Hello', Text: 'é "q" \n 😀', TimeoutMs: '5000' }, nobody)],
      [`/Viewing?itemType=Movie&itemId=${film.Id}&itemName=Long%20Drift`, undefined, general('DisplayContent', { ItemId: film.Id, ItemName: 'Long Drift', ItemType: 'Movie' }, nobody)]]) assert.deepEqual(await tell(phone, path, body), want)
    for (const [path, body] of [['/Playing/Dance'], ['/Playing/Seek?seekPositionTicks=x'], ['/Command/Dance'], ['/System/Dance'], ['/Command', { Name: 'Dance' }], ['/Message', { Header: 'x' }], ['/Message', {}], [`/Viewing?itemType=Movie&itemId=${film.Id}`]]) assert.equal(await status(phone.post(S + path, body)), 400, path)
    const other = await open(); await tell(phone, '/Message', { Text: 'two windows' }); await tell(phone, '/Playing/Stop'); assert.equal(heard.length, 1); other.close()
    const script = await api.post('/Auth/Keys?app=Tell') && (await api.get('/Auth/Keys')).json.Items.find(k => k.AppName === 'Tell').AccessToken; heard.length = 0
    assert.equal((await fetch(`${server.url}${S}/Message`, { method: 'POST', headers: { Authorization: `MediaBrowser Token="${script}"`, 'Content-Type': 'application/json' }, body: '{"Text":"by a key"}' })).status, 204); await until('the key is heard', () => heard.length); assert.equal(heard[0].Data.Arguments.Text, 'by a key'); await api.del(`/Auth/Keys/${script}`)
  })
  test('DIFF-727 DIFF-728 DIFF-729 nothing for nobody', async () => {
    const film = await api.movie('Long Drift'), [ep] = await api.episodes(), { Policy } = (await api.get(`/Users/${ids.ann}`)).json, shows = (await api.get('/Library/VirtualFolders')).json.find(l => l.CollectionType === 'tvshows').ItemId, P = `${S}/Playing?playCommand=PlayNow&itemIds=`
    await api.post(`/Users/${ids.ann}/Policy`, { ...Policy, EnableAllFolders: false, EnabledFolders: [shows] }); const [, data] = await tell(api, `/Playing?playCommand=PlayNow&itemIds=${film.Id},${ep.Id}`); assert.deepEqual(data.ItemIds, differs({ jellyfin: [film.Id, ep.Id], peebee: [ep.Id] }))
    await api.post(`/Users/${ids.ann}/Policy`, Policy); for (const q of [NOWHERE, '']) assert.equal(await status(phone.post(P + q)), differs({ jellyfin: 204, peebee: 404 }), q)
    assert.equal(await status(eve.post(`/Sessions/${(await session('ann phone')).Id}/Message`, { Text: 'x' })), differs({ jellyfin: 204, peebee: 404 }))
  })
})

describe('watching together', 60000, ({ test, before, after }) => {
  let films, guest, a, b
  const all = []
  before(async () => { await filled(); films = (await api.movies()).Items.map(i => i.Id); await api.post('/Users/New', { Name: 'marlin', Password: 'sync-Pass' }); guest = await api.as('sync-b', 'marlin', 'sync-Pass'); a = await listen(await api.as('sync-a')); b = await listen(guest) })
  after(async () => { for (const w of all) w.close(); await api.del(`/Users/${guest.userId}`) })
  /// Someone with a socket. `go` asks for something, and `next` waits for what is heard then, and forgets it.
  const listen = async who => {
    const w = new WebSocket(`${server.url.replace('http', 'ws')}/socket?ApiKey=${who.token}&deviceId=${who.device}`), heard = []; all.push(w); w.onmessage = m => { const j = JSON.parse(m.data); if (/^SyncPlay/.test(j.MessageType)) heard.push(j.Data) }; await new Promise((ok, no) => { w.onopen = ok; w.onerror = no })
    const me = { who, w, heard, go: async (what, body) => { const r = await who.post(`/SyncPlay/${what}`, body); assert.ok([200, 204].includes(r.status), `${what}: ${r.status}`); return r.json }, groups: async () => (await who.get('/SyncPlay/List')).json,
      next: async what => { const n = await until(what, () => { const at = heard.findIndex(d => (d.Command ?? d.Type) === what); return at >= 0 && at + 1 }, 10000); return heard.splice(0, n).at(-1) },
      list: async why => { for (;;) { const d = (await me.next('PlayQueue')).Data; if (d.Reason === why) { me.item = d.Playlist[d.PlayingItemIndex]?.PlaylistItemId; return d } } } }
    return me
  }
  const ready = (who, seconds, more) => who.go('Ready', { When: new Date().toISOString(), PositionTicks: Math.round(seconds * 1e7), IsPlaying: false, PlaylistItemId: who.item, ...more })
  const both = async what => { const [x, y] = await Promise.all([a.next(what), b.next(what)]); assert.deepEqual([x.When, x.PositionTicks, x.PlaylistItemId], [y.When, y.PositionTicks, y.PlaylistItemId]); return x }
  const lists = async why => { const [x, y] = await Promise.all([a.list(why), b.list(why)]); assert.deepEqual(x.Playlist, y.Playlist); return { films: x.Playlist.map(e => films.indexOf(e.ItemId)), at: x.PlayingItemIndex, from: x.StartPositionTicks / 1e7, repeat: x.RepeatMode, order: x.ShuffleMode } }
  /// The two of them, with these films, at this one.
  const group = async (at = 3, seconds = 0) => { for (const x of [a, b]) x.heard.length = 0; const g = await a.go('New', { GroupName: 'Film night' }); await b.go('Join', { GroupId: g.GroupId }); await a.go('SetNewQueue', { PlayingQueue: films, PlayingItemPosition: at, StartPositionTicks: seconds * 1e7 }); await lists('NewPlaylist'); return g.GroupId }
  const playing = async (at, seconds) => { const g = await group(at, seconds); await ready(a, seconds); await ready(b, seconds); await both('Unpause'); return g }
  const early = d => Date.parse(d.When) - Date.parse(d.EmittedAt)
  test('SYNC-1 a group, and who is in it', async () => {
    assert.deepEqual(await a.groups(), []); await a.go('Pause'); assert.equal((await a.next('NotInGroup')).GroupId, '0'.repeat(32)); await a.go('Join', { GroupId: NOWHERE }); await a.next('GroupDoesNotExist')
    const g = await a.go('New', { GroupName: ' Film night ' }); assert.deepEqual([g.GroupName, g.State, g.Participants], ['Film night', 'Idle', [USER]]); assert.deepEqual((await a.next('GroupJoined')).Data.Participants, [USER]); assert.equal(early(await a.next('Stop')) <= 0, true)
    assert.equal((await b.groups())[0].GroupId, g.GroupId); await b.go('Join', { GroupId: g.GroupId }); assert.equal((await a.next('UserJoined')).Data, 'marlin'); assert.deepEqual((await b.next('GroupJoined')).Data.Participants, [USER, 'marlin'])
    assert.deepEqual((await guest.get(`/SyncPlay/${g.GroupId}`)).json.Participants, [USER, 'marlin']); assert.equal((await guest.get(`/SyncPlay/${NOWHERE}`)).status, 404)
    await b.go('Leave'); assert.equal((await b.next('GroupLeft')).GroupId, g.GroupId); assert.equal((await a.next('UserLeft')).Data, 'marlin'); await a.go('Leave'); assert.deepEqual(await a.groups(), [])
    assert.equal((await api.post('/SyncPlay/New', { GroupName: 'x'.repeat(201) })).status, 400)
  })
  test('SYNC-2 a film starts for everyone at the same moment, once all have loaded it', async () => {
    await group(3, 50); await ready(a, 50); assert.equal((await a.next('Pause')).PositionTicks, 5e8); assert.equal((await a.groups())[0].State, 'Waiting')
    // Too far off, and about another film.
    await ready(b, 53); assert.equal((await b.next('Seek')).PositionTicks, 5e8); await ready(b, 50, { PlaylistItemId: NOWHERE }); await b.list('SetCurrentItem'); await ready(b, 50.1); const d = await both('Unpause'); assert.equal(d.PositionTicks, 5e8); assert.ok(Math.abs(early(d) - 1000) < 100, `${early(d)}`); assert.equal((await b.groups())[0].State, 'Playing')
  })
  test('SYNC-3 pausing, going on and jumping', async () => {
    await group(3, 50); for (const x of [a, b]) await x.go('Ping', { Ping: 0 }); await ready(a, 50); await ready(b, 50); await both('Unpause')
    await sleep(700) // sleep: the film starts half a second from then, and has to have played a little
    await b.go('Pause'); const p = await both('Pause'); assert.ok(p.PositionTicks > 5e8 && p.PositionTicks < 54e7); assert.deepEqual((await a.next('StateUpdate')).Data, { State: 'Paused', Reason: 'Pause' })
    await a.go('Seek', { PositionTicks: 1e9 }); await both('Seek'); await ready(a, 100); await ready(b, 100); assert.equal((await both('Pause')).PositionTicks, 1e9); assert.equal((await a.groups())[0].State, 'Paused')
    // The slowest connection counts, there and back.
    await a.go('Ping', { Ping: 20 }); await b.go('Ping', { Ping: 900 }); await a.go('Unpause'); const u = await both('Unpause'); assert.equal(u.PositionTicks, 1e9); assert.ok(Math.abs(early(u) - 1800) < 100, `${early(u)}`)
    await b.go('Seek', { PositionTicks: 15e8 }); assert.equal((await both('Seek')).PositionTicks, 15e8); await ready(a, 150); await ready(b, 150); assert.equal((await both('Unpause')).PositionTicks, 15e8)
    await a.go('Seek', { PositionTicks: 1e13 }); assert.equal((await both('Seek')).PositionTicks, 4e9);
    await a.go('Stop'); await both('Stop'); assert.equal((await a.groups())[0].State, 'Idle'); await b.go('Unpause'); assert.deepEqual((await lists('NewPlaylist')).at, 3)
  })
  test('SYNC-4 the others wait for whoever has to load, joins or leaves', async () => {
    const g = await playing(3, 50); await b.go('Buffering', { When: new Date().toISOString(), PositionTicks: 5e8, IsPlaying: true, PlaylistItemId: b.item }); const at = (await a.next('Pause')).PositionTicks; await until('the reason', async () => (await b.next('StateUpdate')).Data.Reason === 'Buffer')
    // It went on playing while it loaded, so the others start when it gets to them.
    await ready(b, at / 1e7 - 3, { IsPlaying: true }); const d = await a.next('Unpause'); assert.equal(d.PositionTicks, at); assert.ok(early(d) > 2500 && early(d) < 3100, `${early(d)}`)
    await b.go('Leave'); await a.next('UserLeft'); await b.go('Join', { GroupId: g }); await a.next('Pause'); assert.equal((await b.list('NewPlaylist')).PlayingItemIndex, 3); assert.equal((await a.groups())[0].State, 'Waiting'); await b.go('Leave'); await a.next('Unpause'); assert.equal((await a.groups())[0].State, 'Playing')
    await b.go('Join', { GroupId: g }); await b.list('NewPlaylist'); await b.go('SetIgnoreWait', { IgnoreWait: true }); await both('Unpause'); await a.go('Unpause'); await a.next('Unpause')
  })
  test('DIFF-730 someone whom the others needn\'t wait for has to load', async () => {
    await playing(3, 50); await b.go('SetIgnoreWait', { IgnoreWait: true }); await b.go('Buffering', { When: new Date().toISOString(), PositionTicks: 5e8, IsPlaying: true, PlaylistItemId: b.item }); assert.equal((await a.groups())[0].State, differs({ jellyfin: 'Waiting', peebee: 'Playing' }))
  })
  test('SYNC-5 DIFF-731 the list of a group', async () => {
    await playing(1, 0); const change = async (what, body, why) => { await a.go(what, body); return lists(why) }, ids = () => a.item
    let l = await change('NextItem', { PlaylistItemId: ids() }, 'NextItem'); assert.deepEqual([l.at, l.from], [2, 0]); assert.equal((await a.groups())[0].State, 'Waiting')
    // Both say it when a film ends. The second is about one that has gone.
    await b.go('NextItem', { PlaylistItemId: NOWHERE }); l = await change('PreviousItem', { PlaylistItemId: ids() }, 'PreviousItem'); assert.equal(l.at, 1)
    l = await change('Queue', { ItemIds: [films[0]], Mode: 'Queue' }, 'Queue'); assert.deepEqual(l.films, [0, 1, 2, 3, 4, 0]); l = await change('Queue', { ItemIds: [films[4]], Mode: 'QueueNext' }, 'QueueNext'); assert.deepEqual([l.films, l.at], [[0, 1, 4, 2, 3, 4, 0], 1])
    l = await change('SetShuffleMode', { Mode: 'Shuffle' }, 'ShuffleMode'); assert.deepEqual([l.films[0], l.at, l.order, [...l.films].sort()], [1, 0, 'Shuffle', [0, 0, 1, 2, 3, 4, 4]]); l = await change('SetShuffleMode', { Mode: 'Sorted' }, 'ShuffleMode'); assert.deepEqual([l.films, l.at], [[0, 1, 4, 2, 3, 4, 0], 1])
    l = await change('SetRepeatMode', { Mode: 'RepeatAll' }, 'RepeatMode'); assert.equal(l.repeat, 'RepeatAll'); l = await change('PreviousItem', { PlaylistItemId: ids() }, 'PreviousItem'); l = await change('PreviousItem', { PlaylistItemId: ids() }, 'PreviousItem'); assert.equal(l.at, 6)
    await change('SetRepeatMode', { Mode: 'RepeatOne' }, 'RepeatMode'); l = await change('NextItem', { PlaylistItemId: ids() }, 'NextItem'); assert.equal(l.at, 6)
    l = await change('RemoveFromPlaylist', { PlaylistItemIds: [ids()], ClearPlaylist: false, ClearPlayingItem: false }, 'RemoveItems'); assert.deepEqual([l.films, l.at], [[0, 1, 4, 2, 3, 4], 5])
    l = await change('SetNewQueue', { PlayingQueue: films, PlayingItemPosition: 0, StartPositionTicks: 0 }, 'NewPlaylist'); assert.equal(l.repeat, 'RepeatNone'); await a.go('PreviousItem', { PlaylistItemId: ids() })
    const move = NewIndex => change('MovePlaylistItem', { PlaylistItemId: ids(), NewIndex }, 'MoveItem'); l = await move(2); assert.deepEqual([l.films, l.at], [[1, 2, 0, 3, 4], 2]); const it = ids(); l = await move(99); assert.deepEqual([l.films, l.at], [[1, 2, 3, 4, 0], 4])
    await a.go('SetPlaylistItem', { PlaylistItemId: NOWHERE }); l = await change('SetRepeatMode', { Mode: 'RepeatNone' }, 'RepeatMode'); assert.equal(l.at, differs({ jellyfin: -1, peebee: 4 }))
    l = await change('SetPlaylistItem', { PlaylistItemId: it }, 'SetCurrentItem'); assert.equal(l.at, 4); l = await change('RemoveFromPlaylist', { ClearPlaylist: true, ClearPlayingItem: false }, 'RemoveItems'); assert.deepEqual([l.films, l.at], [[0], 0])
    l = await change('RemoveFromPlaylist', { ClearPlaylist: true, ClearPlayingItem: true }, 'RemoveItems'); assert.deepEqual([l.films, l.at], [[], -1]); await both('Stop'); assert.equal((await a.groups())[0].State, 'Idle')
    for (const bad of [{ ItemIds: ['x'], Mode: 'Queue' }, { ItemIds: [], Mode: 'x' }]) assert.equal((await a.who.post('/SyncPlay/Queue', bad)).status, 400)
  })
  test('SYNC-6 who may watch together, and what', async () => {
    const policy = (await api.get(`/Users/${guest.userId}`)).json.Policy, limit = more => api.post(`/Users/${guest.userId}/Policy`, { ...policy, ...more }), may = async () => [(await guest.get('/SyncPlay/List')).status, (await guest.post('/SyncPlay/New', { GroupName: 'x' })).status, (await guest.post('/SyncPlay/Pause')).status]
    await b.go('Leave'); await a.go('New', { GroupName: 'x' }); assert.equal(policy.SyncPlayAccess, 'CreateAndJoinGroups'); assert.equal((await guest.post('/SyncPlay/Pause')).status, 403)
    assert.equal((await limit({ SyncPlayAccess: 'JoinGroups' })).status, 204); assert.equal((await guest.get('/Users/Me')).json.Policy.SyncPlayAccess, 'JoinGroups'); assert.deepEqual(await may(), [200, 403, 403])
    await limit({ SyncPlayAccess: 'None' }); assert.deepEqual(await may(), [403, 403, 403]); assert.equal((await limit({ SyncPlayAccess: 'x' })).status, 400)
    // Only shows. A group with a film is hidden, and one with him in it doesn't take a film.
    const shows = (await api.get('/UserViews')).json.Items.find(l => l.Name === 'Shows').Id, queue = { PlayingQueue: films, PlayingItemPosition: 0, StartPositionTicks: 0 }
    await limit({ EnableAllFolders: false, EnabledFolders: [shows] }); const { GroupId } = (await a.groups())[0]; await a.go('SetNewQueue', queue); await a.list('NewPlaylist'); b.heard.length = 0
    assert.deepEqual([await b.groups(), (await guest.get(`/SyncPlay/${GroupId}`)).status], [[], 404]); await b.go('Join', { GroupId }); await b.next('LibraryAccessDenied')
    const g = await a.go('New', { GroupName: 'y' }); await b.go('Join', { GroupId: g.GroupId }); a.heard.length = 0; await a.go('SetNewQueue', queue); assert.equal((await a.groups())[0].State, 'Idle'); await limit({}); assert.equal((await anon())[0], 401)
  })
  const anon = async () => [(await api.anon().get('/SyncPlay/List', { anonymous: true })).status]
  test('SYNC-7 whoever closes the app is out of the group', async () => {
    const g = await playing(3, 50), more = await listen(guest)
    // The socket may be open before the server has added it to the session.
    let answered = false
    more.w.addEventListener('message', m => { if (JSON.parse(m.data).MessageType === 'KeepAlive') answered = true })
    more.w.send('{"MessageType":"KeepAlive"}')
    await until('the second socket to answer', () => answered, 10000)
    b.w.close()
    await sleep(500) // sleep: nothing says that he stayed, over his other connection
    assert.equal((await a.groups())[0].Participants.length, 2)
    b = more; await b.go('Join', { GroupId: g }); a.heard.length = 0; b.w.close(); assert.equal((await a.next('UserLeft')).Data, 'marlin'); assert.deepEqual((await a.groups())[0].Participants, [USER])
    const tablet = await api.as('sync-tablet'), t = await listen(tablet); await t.go('Join', { GroupId: g }); await a.next('UserJoined'); await tablet.post('/Sessions/Logout'); await a.next('UserLeft'); a.w.close(); await until('the empty group to go', async () => !(await api.get('/SyncPlay/List')).json.length)
  })
  test('SYNC-8 the time on the server', async () => {
    const before = Date.now(), t = (await api.anon().get('/GetUtcTime', { anonymous: true })).json; for (const n of ['RequestReceptionTime', 'ResponseTransmissionTime']) assert.ok(Date.parse(t[n]) >= before - 1 && Date.parse(t[n]) <= Date.now() + 1, t[n])
  })
})

describe('our own protocol', 60000, ({ test, before, after }) => {
  let film, show, guest, admin, open = [], libraries, theirs
  before(async () => {
    if (TARGET !== 'peebee') return
    await filled(); admin = await api.as('talker'); film = (await api.movie('Long Drift')).Id; show = (await api.items('recursive=true&includeItemTypes=Series')).Items[0].Id; assert.equal((await api.post('/Peebee/Protocol', { On: true })).status, 204)
    const { json: { Id, Policy } } = await api.post('/Users/New', { Name: 'talks', Password: 'talk-Pass' }); theirs = Id; libraries = async EnabledFolders => assert.equal((await api.post(`/Users/${Id}/Policy`, { ...Policy, EnableAllFolders: false, EnabledFolders })).status, 204)
    await libraries([(await api.get('/UserViews')).json.Items.find(v => v.Name === 'Movies').Id]); guest = await api.as('talks-tv', 'talks', 'talk-Pass')
  })
  after(async () => { for (const t of open) t.close(); if (TARGET === 'peebee') { await api.post('/Peebee/Protocol', { On: false }); await api.del(`/Users/${theirs}`) } })
  const talk = async who => { const t = await Talk.open(who); open.push(t); return t }, LARGE = '/Items?recursive=true&fields=Overview,MediaSources,MediaStreams,Path,People,Genres,Chapters,ProviderIds'
  test('PROTO-5 PROTO-6 a question gets the same answer as by HTTP, with the same rights', { skip: TARGET !== 'peebee' }, async () => {
    for (const who of [admin, guest]) {
      const t = await talk(who), u = `userId=${who.userId}`, paths = ['/UserViews', `/UserViews?${u}`, '/Items', LARGE, `/Items/${film}`, `/Items/${show}`, `/Items/${NOWHERE}`, `/Items/Latest?${u}&limit=100`, `/Items/Filters?${u}`, `/UserItems/Resume?${u}`, `/Shows/NextUp?${u}`, `/Shows/${show}/Episodes?${u}`, `/Shows/${show}/Seasons?${u}`, '/Genres', '/Users', '/Users/Me', `/Users/${who.userId}`, `/Users/${api.userId}`, `/Items?userId=${api.userId}`, `/Playlists/${NOWHERE}`, '/items?searchTerm=r%C3%A9d&recursive=TRUE', '/Items?limit=x']
      await until('its hello', () => t.version === 1, 2000)
      for (const p of paths) { const [a, b] = [await t.call('GET', p), await who.get(p)]; assert.deepEqual([a.status, a.text, a.type], [b.status, b.text, b.type], p); assert.equal((await t.call('GET', p, undefined, false)).packed, false) }
      // Changes go this way too, and count at once.
      for (const [m, p, what, to] of [['POST', 'UserFavoriteItems', 'IsFavorite', true], ['DELETE', 'UserFavoriteItems', 'IsFavorite', false], ['POST', 'UserPlayedItems', 'Played', true], ['DELETE', 'UserPlayedItems', 'Played', false]]) { assert.equal((await t.call(m, `/${p}/${film}?${u}`)).status, 200); assert.equal((await who.state(film))[what], to, `${m} ${p}`) }
      assert.equal((await t.call('POST', `/UserItems/${film}/UserData?${u}`, { PlaybackPositionTicks: 50000000 })).status, 200); assert.equal((await who.state(film)).PlaybackPositionTicks, 50000000); await who.watched(film, false)
      // Each question passes the door anew.
      if (who === guest) { const had = await t.call('GET', '/UserViews'); await libraries([]); const has = await t.call('GET', '/UserViews'); assert.ok(JSON.parse(had.text).Items.length === 1 && !JSON.parse(has.text).Items.length); assert.equal((await t.call('GET', `/Items/${film}`)).status, 404) }
    }
  })
  test('PROTO-6 what may not be asked this way', { skip: TARGET !== 'peebee' }, async () => {
    const t = await talk(admin), other = guest.token
    // `access.mjs` says of each call whether it may be. The server's own list has to be the same.
    const calls = Object.entries(CALLS).filter(([c]) => /^(GET|POST|DELETE) /.test(c)); while (calls.length) await Promise.all(calls.splice(0, 30).map(async ([call, { talks }]) => {
      const [method, path] = call.split(' '), a = await t.call(method, `/${path.replaceAll('*', NOWHERE).replaceAll('#', '1')}`, method === 'POST' ? {} : undefined); assert.equal(a.status === 421, !talks, `${call}: ${a.status}`)
    }))
    // Another sign-in, or a line that ends and goes on as another head.
    for (const p of [`/Users/Me?ApiKey=${other}`, `/Users/Me?apikey=${other}`, `/Users/Me?x=1&ticket=t${other}`, 'Users/Me', '', 'http://elsewhere/Users/Me', '/Users/Me HTTP/1.1\r\nAuthorization: MediaBrowser Token="x"\r\nX: ', '/Users/Me\n', '/Üsers/Me', `/Items?x=${'a'.repeat(8200)}`]) assert.equal((await t.call('GET', p)).status, 400, p.slice(0, 60))
    assert.equal((await t.call('GET', '/Users/Me')).status, 200); assert.equal(t.why, 0)
  })
  test('PROTO-7 a large answer holds up no small one, and no more comes than was asked for', { skip: TARGET !== 'peebee' }, async () => {
    const own = (await admin.get(`/Items/${film}?userId=${admin.userId}`)).json, says = async Overview => assert.equal((await api.post(`/Items/${film}`, { ...own, Overview })).status, 204); await says('Deep water. '.repeat(12000))
    try {
    const t = await talk(admin), size = (await admin.get(LARGE)).buf.length, big = n => t.say(ask(n, 'GET', LARGE, '', false)); assert.ok(size > 60000, `${size}`)
    big(1); await until('the first', () => t.answers.get(1)?.done, 5000)
    // A megabyte at first, for all of them together. Then as much as is said, to the byte.
    const M = 1048576, many = Math.min(30, Math.ceil(2 * M / size)); let n = 1; for (let i = 0; i < many; i++) big(++n)
    await until('a megabyte', () => t.bytes >= M, 5000); await sleep(300); // sleep: to see that no more comes
    assert.equal(t.bytes, M)
    t.say(more(1000)); await until('a little more', () => t.bytes >= M + 1000, 2000); await sleep(100); // sleep: the same
    assert.equal(t.bytes, M + 1000)
    // One that isn't wanted any more takes nothing of what is let through, and what isn't there can't be dropped.
    const half = [...t.answers].filter(([, a]) => !a.done).map(([k]) => k), gone = half[0]; assert.ok(half.length > 1); t.say(drop(gone)); t.say(drop(gone)); t.say(drop(999))
    // A small question is asked last, and is through before any of them.
    const small = n + 1; t.say(ask(small, 'GET', '/Users/Me', '', false)); t.say(more(8 * M)); const rest = [...Array(n - 1)].map((_, i) => i + 2).filter(k => k !== gone)
    await until('the rest', () => rest.every(k => t.answers.get(k)?.done), 10000); assert.ok(half.slice(1).every(k => t.order.lastIndexOf(small) < t.order.lastIndexOf(k)), `${t.order.slice(-60)}`); assert.equal(t.answers.get(gone).done, false); for (const k of rest) assert.equal(t.answers.get(k).text.length, t.answers.get(1).text.length)
    // Four sockets with 31 answers of a megabyte each, that nobody fetches: they are made only as there is room, and yet all come in the end.
    await says('Deep water. '.repeat(75000)); const hog = await api.as('hog'), all = [], own4 = () => +readFileSync(`/proc/${server.proc.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1] / 1024
    for (let i = 0; i < 4; i++) all.push(await talk(hog)); const before = own4(); for (const s of all) for (let i = 1; i <= 31; i++) s.say(ask(i, 'GET', `/Items/${film}`, '', false)); await until('a megabyte for each', () => all.every(s => s.bytes === M), 10000); await sleep(200) // sleep: whatever else it would make
    const grown = own4() - before; assert.ok(grown < 70, `the server grew by ${Math.round(grown)} MB`); assert.equal((await admin.get('/Users/Me')).status, 200)
    const s = all[0]; s.say(ask(32, 'GET', '/Users/Me')); let got = 0; await until('all 31', () => { if (s.bytes >= got + M) { got = s.bytes; s.say(more(4 * M)) } return s.answers.get(31)?.done && s.answers.get(32)?.done }, 15000)
    for (let i = 1; i <= 31; i++) assert.ok(s.answers.get(i).text.length > 9e5)
    } finally { await says(own.Overview ?? '') }
  })
  test('PROTO-8 whoever breaks the rules is hung up on, and nobody else', { skip: TARGET !== 'peebee' }, async () => {
    // Those of the tests before count as well.
    for (const t of open.splice(0)) { t.close(); await t.over() }
    const well = await talk(admin), M = 1048576, ends = async (why, ...said) => { const t = await talk(guest); for (const s of said) t.say(s); assert.equal(await t.over(), why, `${said.map(s => s.length)}`) }
    await ends(1002, Buffer.alloc(0)); await ends(1002, Buffer.from([9, 0, 0, 0, 0])); await ends(1002, Buffer.from([2, 1, 0, 0, 0])); await ends(1002, ask(1, 9, '/Users/Me')); await ends(1002, ask(1, 'GET', '/Users/Me').subarray(0, 12)); await ends(1002, Buffer.concat([drop(1), Buffer.from([0])])); await ends(1002, Buffer.from([1, 1, 0]))
    await ends(1002, ask(5, 'GET', '/Users/Me'), ask(5, 'GET', '/Users/Me')); await ends(1002, ask(5, 'GET', '/Users/Me'), ask(4, 'GET', '/Users/Me')); await ends(1002, ask(0, 'GET', '/Users/Me'))
    await ends(1003, 'Hello'); await ends(1008, more(15 * M), more(M)); await ends(1008, more(0xffffffff))
    // More than 32 open at once. They stay open, because no more may come.
    const t = await talk(admin); let n = 0; while (t.bytes < M) { if (t.why) throw Error('closed'); t.say(ask(++n, 'GET', LARGE, '', false)); await sleep(3); if ([...t.answers.values()].filter(a => !a.done).length > 1 && t.bytes >= M) break } // sleep: they come in between
    for (let i = 0; i < 40; i++) t.say(ask(++n, 'GET', '/Users/Me')); assert.equal(await t.over(), 1008)
    // A fifth socket of one sign-in isn't opened, until one of the four is closed.
    const lone = await api.as('lone'), four = []; for (let i = 0; i < 4; i++) four.push(await talk(lone)); await assert.rejects(talk(lone), /refused/); four[0].close(); await until('room for another', () => talk(lone).catch(() => null), 3000)
    assert.equal((await well.call('GET', '/Users/Me')).status, 200)
  })
})
describe('live updates', 60000, ({ test, before, after }) => {
  let guest, film
  const all = []
  before(async () => { await filled(); film = (await api.movie('Long Drift')).Id; await api.post('/Users/New', { Name: 'listener', Password: 'listen-Pass' }); guest = await api.as('listener', 'listener', 'listen-Pass') })
  after(() => { for (const w of all) w.close() })
  /// Opens a socket, or fails. `heard` fills with its messages.
  const listen = (who, query = `?ApiKey=${who.token}&deviceId=${who.device}`) => new Promise((done, fail) => {
    const w = new WebSocket(`${server.url.replace('http', 'ws')}/socket${query}`); all.push(w); w.heard = []
    w.onmessage = m => w.heard.push(JSON.parse(m.data)); w.onopen = () => done(w); w.onerror = () => fail(Error('refused')); w.onclose = () => { w.shut = true }
  })
  const news = (w, id) => w.heard.filter(m => m.MessageType === 'UserDataChanged').flatMap(m => m.Data.UserDataList).filter(d => d.ItemId === id)
  test('LIVE-1 the socket needs a sign-in', async () => {
    await assert.rejects(listen(null, '')); await assert.rejects(listen(null, `?ApiKey=${NOWHERE}`)); await listen(api)
    assert.equal((await api.get('/socket')).status, 404)
  })
  test('LIVE-2 keeping it open', async () => {
    const w = await listen(api); const [first] = await until('the first message', () => w.heard.length && w.heard)
    assert.equal(first.MessageType, 'ForceKeepAlive'); assert.ok(first.Data >= 10)
    w.send('{"MessageType":"KeepAlive"}'); await until('the answer', () => w.heard.some(m => m.MessageType === 'KeepAlive'))
    // jellyfin-mpv-shim passes over an ID that it has had, so it was deaf once the server had restarted.
    const change = async w => { for (const on of [true, false]) { await api.favourite(film, on); await until('the change', () => news(w, film).at(-1)?.IsFavorite === on) } }
    await change(w); await server.restart(); await until('the server', async () => (await api.get('/Users/Me')).status === 200); const again = await until('a new socket', () => listen(api)); await change(again)
    const ids = [...w.heard, ...again.heard].map(m => m.MessageId); assert.deepEqual(ids, [...new Set(ids)])
  })
  test('LIVE-3 what is watched on one device is heard on the others', async () => {
    const phone = await api.as('phone'), mine = [await listen(api), await listen(phone)], theirs = await listen(guest)
    const hears = async (what, id, is) => { for (const w of mine) await until(what, () => { const d = news(w, id).at(-1); return d && is(d) }) }
    await phone.watched(film, true); await hears('watched', film, d => d.Played === true)
    await phone.watched(film, false); await hears('unwatched', film, d => d.Played === false)
    await phone.favourite(film, true); await hears('a favourite', film, d => d.IsFavorite === true); await phone.favourite(film, false)
    await phone.watchTo(film, 100); await hears('the resume point', film, d => d.PlaybackPositionTicks === 1e9); await phone.watched(film, false)
    const [e] = (await api.items('recursive=true&includeItemTypes=Episode&sortBy=SortName')).Items
    await phone.watched(e.Id, true); await hears('the season', e.SeasonId, d => d.UnplayedItemCount === 1); await phone.watched(e.Id, false)
    await hears('the season after undoing the watch', e.SeasonId, d => d.UnplayedItemCount === 2)
    // After both of the phone user's sockets have heard the last change, check that the guest's is still listening.
    theirs.send('{"MessageType":"KeepAlive"}')
    await until('the guest socket to answer', () => theirs.heard.some(m => m.MessageType === 'KeepAlive'))
    assert.equal(theirs.heard.filter(m => m.MessageType === 'UserDataChanged').length, 0)
  })
  test('DIFF-25 a show hears that its episode was watched', async () => {
    const w = await listen(api), [e] = (await api.items('recursive=true&includeItemTypes=Episode&sortBy=SortName')).Items
    await api.watched(e.Id, true); await until('the season', () => news(w, e.SeasonId).some(d => d.UnplayedItemCount === 1))
    await api.watched(e.Id, false); await until('the season again', () => news(w, e.SeasonId).some(d => d.UnplayedItemCount === 2))
    assert.deepEqual(news(w, e.SeriesId).map(d => d.UnplayedItemCount), differs({ jellyfin: [], peebee: [2, 3] }))
  })
  test('LIVE-4 signing out closes the socket', async () => {
    const tablet = await api.as('tablet'), w = await listen(tablet), other = await listen(api)
    await tablet.post('/Sessions/Logout'); await until('the socket to close', () => w.shut); assert.ok(!other.shut)
    const theirs = await listen(guest); assert.equal((await api.del(`/Users/${guest.userId}`)).status, 204); await until('the deleted user to be cut off', () => theirs.shut)
  })
  test('LIVE-5 broken messages harm nobody else', async () => {
    const { connect } = await import('node:net'), good = await listen(api), { hostname, port } = new URL(server.url)
    const raw = bytes => new Promise(done => {
      const s = connect(+port, hostname, () => s.write(`GET /socket?ApiKey=${api.token} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`))
      s.once('data', d => { assert.match(d.toString('latin1'), /^HTTP\/1.1 101 [^]*s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/); s.write(Buffer.from(bytes)); setTimeout(() => { s.destroy(); done() }, 200) }); s.on('error', () => done())
    })
    // Not masked; a length nobody could send; an unknown kind; half a frame; masked nonsense.
    for (const bytes of [[0x81, 2, 65, 66], [0x81, 0xff, 0x7f, 255, 255, 255, 255, 255, 255, 255, 1, 2, 3, 4], [0x83, 0x80, 0, 0, 0, 0], [0x81], [0x81, 0x83, 0, 0, 0, 0, 1, 2, 3]]) await raw(bytes)
    good.send('{"MessageType":"KeepAlive"}'); await until('the answer', () => good.heard.some(m => m.MessageType === 'KeepAlive')); assert.equal((await api.get('/System/Info')).status, 200)
  })
})

describe('users', 60000, ({ test, before }) => {
  let guest, id
  before(filled)
  const add = (Name, Password = 'guppy-Pass') => api.post('/Users/New', { Name, Password })
  test('USER-1 an administrator adds a user who is not one', async () => {
    const r = await add('guppy'); assert.equal(r.status, 200); assert.equal(r.json.Policy.IsAdministrator, false); id = r.json.Id
    guest = await api.as('guest', 'guppy', 'guppy-Pass')
  })
  test('USER-2 empty and taken names are refused', async () => {
    assert.equal((await add('')).status, 400); assert.equal((await add('GUPPY')).status, 400)
  })
  test('USER-3 others cannot administer', async () => {
    const tried = [await guest.post('/Users/New', { Name: 'z', Password: 'z' }), await guest.del(`/Users/${api.userId}`), await guest.post('/Library/Refresh'),
      await addLibrary(guest, 'Mine', 'movies', `${MEDIA}/movies`), await guest.del('/Library/VirtualFolders?name=Movies')]
    assert.deepEqual(tried.map(r => r.status), [403, 403, 403, 403, 403])
    assert.equal((await api.get('/Library/VirtualFolders')).json.length, 2)
  })
  test('DIFF-7 others listing the users', async () => {
    const r = await guest.get('/Users'); assert.equal(r.status, differs({ jellyfin: 200, peebee: 403 }))
    if (TARGET === 'jellyfin') assert.ok(r.json.some(u => u.Name === USER && u.Policy.IsAdministrator))
    assert.equal((await api.get('/Users')).json.length, 2)
    assert.equal((await guest.get(`/Users/${api.userId}`)).status, differs({ jellyfin: 200, peebee: 403 }))
    assert.equal((await guest.get(`/Users/${id}`)).json.Name, 'guppy'); assert.equal((await api.get(`/Users/${id}`)).json.Name, 'guppy')
    assert.equal((await api.get(`/Users/${NOWHERE}`)).status, 404)
  })
  test('USER-7 strangers learn no names', async () => {
    const r = await api.anon().get('/Users/Public', { anonymous: true }); assert.deepEqual([r.status, r.json], [200, []])
  })
  test('DIFF-8 others reading system info', async () => {
    const r = await guest.get('/System/Info'), paths = Object.entries(r.json).filter(([k, v]) => k.endsWith('Path') && v)
    assert.equal(r.status, 200); assert.equal(paths.length > 0, differs({ jellyfin: true, peebee: false }), `${paths}`)
  })
  test('USER-4 watch state is private', async () => {
    const red = (await api.movie('Red Tide')).Id
    await guest.watched(red); await guest.favourite(red)
    assert.deepEqual([(await guest.state(red)).Played, (await api.state(red)).Played, (await api.state(red)).IsFavorite], [true, false, false])
    assert.equal((await guest.get(`/Items?userId=${api.userId}&recursive=true`)).status, 403)
    assert.equal((await guest.post(`/UserPlayedItems/${red}?userId=${api.userId}`)).status, 403)
    assert.equal((await api.state(red)).Played, false)
  })
  test('USER-4 another user is refused however they are named', async () => {
    const red = (await api.movie('Red Tide')).Id, them = api.userId
    for (const p of [`/Items/${red}?userId=${them}`, `/UserViews?USERID=${them}`, `/Shows/NextUp?userId=${them}`, `/Users/${them}/Items`, `/Users/${them}/Views`]) assert.equal((await guest.get(p)).status, 403, p)
    assert.equal((await guest.post(`/Users/${them}/PlayedItems/${red}`)).status, 403)
    assert.equal((await guest.get('/UserViews?userId=not-an-id')).status, 400)
    assert.equal((await guest.get('/UserViews?userId=')).status, 200)
  })
  test('DIFF-16 an administrator asking for the watch state of another', async () => {
    const r = await api.get(`/UserViews?userId=${id}`); assert.equal(r.status, differs({ jellyfin: 200, peebee: 403 }))
    const w = await api.post(`/UserFavoriteItems/${(await api.movie('Red Tide')).Id}?userId=${id}`); assert.equal(w.status, differs({ jellyfin: 200, peebee: 403 }))
  })
  test('USER-5 changing a password needs the current one', async () => {
    const tablet = await api.as('tablet', 'guppy', 'guppy-Pass')
    assert.equal((await guest.post('/Users/Password', { CurrentPw: 'wrong', NewPw: 'x' })).status, 403)
    assert.equal((await guest.post('/Users/Password', { CurrentPw: 'guppy-Pass', NewPw: 'second-Pass' })).status, 204)
    assert.equal((await guest.get('/Users/Me')).status, 200); assert.equal((await tablet.get('/Users/Me')).status, 401)
    const a = new Api(server.url, 'pw')
    assert.deepEqual([(await a.signIn('guppy', 'guppy-Pass')).status, (await a.signIn('guppy', 'second-Pass')).status], [401, 200])
  })
  test('USER-8 an administrator sets a password for someone', async () => {
    assert.equal((await guest.post(`/Users/Password?userId=${api.userId}`, { CurrentPw: PASS, NewPw: 'x' })).status, 403)
    assert.equal((await api.post(`/Users/Password?userId=${id}`, { NewPw: 'third-Pass' })).status, 204)
    assert.equal((await guest.get('/Users/Me')).status, 401); assert.equal((await api.get('/Users/Me')).status, 200)
    guest = await api.as('guest', 'guppy', 'third-Pass')
  })
  test('DIFF-17 a user with no password', async () => {
    const r = await add('nopass', ''); assert.equal(r.status, differs({ jellyfin: 200, peebee: 400 }))
    if (TARGET === 'jellyfin') { assert.equal((await new Api(server.url, 'open').signIn('nopass', '')).status, 200); await api.del(`/Users/${r.json.Id}`) }
    assert.equal((await guest.post('/Users/Password', { CurrentPw: 'third-Pass', NewPw: '' })).status, differs({ jellyfin: 204, peebee: 400 }))
  })
  test('USER-760 DIFF-7600 DIFF-7601 pictures of users', async () => {
    const pic = (c, f) => { const p = join(tmp, f); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${c}x${c}`, '-frames:v', '1', p]); return readFileSync(p) }, one = pic(200, 'u1.png'), two = pic(240, 'u2.jpg'), [ann, bob] = ['Pic Ann', 'Pic Bob']
    const make = async n => { const r = await api.post('/Users/New', { Name: n, Password: PASS }); assert.equal(r.status, 200); return new Api(api.url).as(n.replace(' ', ''), n, PASS) }, a = await make(ann), b = await make(bob)
    const send = (who, path, body, type = 'image/png') => fetch(api.url + path, { method: 'POST', headers: { Authorization: `MediaBrowser Token="${who.token}"`, ...(type ? { 'Content-Type': type } : {}) }, body: body.toString('base64') }).then(async r => { await r.arrayBuffer(); return r.status })
    const shown = async path => { const r = await api.anon().get(path, { anonymous: true }); return r.status === 200 ? r.buf : r.status }, at = `/UserImage?userId=${a.userId}`, tag = async (who = a) => (await who.get(`/Users/${a.userId}`)).json.PrimaryImageTag
    assert.equal(await shown(at), 404); assert.equal(await shown('/UserImage'), 400); assert.equal(await tag(), undefined); assert.equal(await send(a, '/UserImage', one), 204)
    const first = await tag(); assert.ok(first); assert.equal(await tag(api), first); assert.equal((await api.anon().signIn(ann)).json.User.PrimaryImageTag, first)
    for (const p of [at, `${at}&tag=${first}`, `/Users/${a.userId}/Images/Primary`, `/Users/${a.userId}/Images/Primary/0`]) assert.ok((await shown(p)).equals(one), p)
    assert.equal((await b.get(at)).status, 200); assert.ok((await a.get('/UserImage')).buf.equals(one)); assert.equal((await b.get('/UserImage')).status, 404)
    const f = join(tmp, 'u-small'); writeFileSync(f, await shown(`${at}&maxWidth=50`)); assert.equal(probe(f).streams[0].width, differs({ jellyfin: 200, peebee: 50 }))
    // Others may not touch it, but an administrator may.
    assert.equal(await send(b, at, two, 'image/jpeg'), 403); assert.equal(await send(b, `/Users/${a.userId}/Images/Primary`, two, 'image/jpeg'), 403); assert.equal((await b.del(at)).status, 403); assert.ok((await shown(at)).equals(one))
    assert.equal(await send(api, at, two, 'image/jpeg'), 204); assert.ok((await shown(at)).equals(two)); assert.notEqual(await tag(), first)
    for (const type of ['', 'text/plain']) assert.equal(await send(a, '/UserImage', one, type), 400); assert.equal(await send(api, `/UserImage?userId=${NOWHERE}`, one), 404)
    assert.equal(await send(a, '/UserImage', Buffer.from('root:x:0:0:root:/root:/bin/sh')), differs({ jellyfin: 204, peebee: 400 })); if (TARGET === 'peebee') assert.ok((await shown(at)).equals(two))
    for (let n = 0; n < 2; n++) assert.equal((await a.del('/UserImage')).status, 204); assert.equal(await shown(at), 404); assert.equal(await tag(), undefined)
    assert.equal(await send(a, `/Users/${a.userId}/Images/Primary`, one), 204); assert.ok((await shown(at)).equals(one)); assert.equal((await api.del(`/Users/${a.userId}`)).status, 204); assert.equal(await shown(at), 404); await api.del(`/Users/${b.userId}`)
  })
  test('USER-6 deleting a user ends their sign-ins', async () => {
    assert.equal((await api.del(`/Users/${NOWHERE}`)).status, 404)
    assert.equal((await api.del(`/Users/${id}`)).status, 204)
    assert.equal((await guest.get('/Users/Me')).status, 401)
    assert.equal((await new Api(server.url, 'gone').signIn('guppy', differs({ jellyfin: '', peebee: 'third-Pass' }))).status, 401)
    if (TARGET === 'jellyfin') return
    // Also one that is just changing its password, which takes a moment.
    const made = (await api.post('/Users/New', { Name: 'leaving', Password: PASS })).json, leaving = await new Api(api.url).as('leaving', 'leaving', PASS)
    const change = leaving.post(`/Users/Password?userId=${made.Id}`, { CurrentPw: PASS, NewPw: 'another' }); await sleep(30); assert.equal((await api.del(`/Users/${made.Id}`)).status, 204); assert.equal((await change).status, 401)
  })
  test('DIFF-1180 guessing the password of a device that is signed in', async () => {
    const r = await add('lender', 'lender-Pass'), lent = await api.as('lent', 'lender', 'lender-Pass'), own = await api.as('own', 'lender', 'lender-Pass'), seen = []
    // Whoever has the token can call the device anything.
    const change = (who, CurrentPw, i = 0) => new Api(server.url, `name${i}`, who.token).post('/Users/Password', { CurrentPw, NewPw: 'lender-New' })
    for (let i = 0; i < 8; i++) seen.push(await change(lent, `guess ${i}`, i))
    assert.deepEqual(seen.map(x => x.status), differs({ jellyfin: Array(8).fill(403), peebee: [403, 403, 403, 403, 403, 429, 429, 429] }))
    if (TARGET === 'peebee') { assert.ok(+seen[5].headers.get('retry-after') >= 1); assert.equal((await change(lent, 'lender-Pass')).status, 429, 'the right password, too early') }
    // The owner's other device isn't held up, and signing in isn't either.
    assert.equal((await new Api(server.url, 'new').signIn('lender', 'lender-Pass')).status, 200); assert.equal((await change(own, 'lender-Pass')).status, 204)
    await api.del(`/Users/${r.json.Id}`)
  })
  test('DIFF-2 the only administrator cannot be deleted', async () => {
    const a = await api.as('diff-2')
    assert.equal((await a.del(`/Users/${a.userId}`)).status, differs({ jellyfin: 500, peebee: 400 }))
    assert.equal((await a.get('/Users/Me')).status, differs({ jellyfin: 401, peebee: 200 }))
    api = await new Api(server.url).as('e2e-admin')
    assert.equal((await api.get('/Users/Me')).json.Policy.IsAdministrator, true)
  })
})

describe('limits', 60000, ({ test, before }) => {
  let kid, shows, hidden, seen
  const list = async (who, q) => (await who.get(`/Items?recursive=true&${q}`)).json, count = async (who, q) => (await list(who, q)).TotalRecordCount
  const limit = async (id, more) => api.post(`/Users/${id}/Policy`, { ...(await api.get(`/Users/${id}`)).json.Policy, ...more })
  const enter = (n, device = 'kid-2') => new Api(server.url, device).signIn(n, 'kid-Pass').then(r => r.status)
  const user = async n => { assert.equal((await api.post('/Users/New', { Name: n, Password: 'kid-Pass' })).status, 200); return api.as(n, n, 'kid-Pass') }
  before(async () => {
    await filled(); shows = (await api.get('/UserViews')).json.Items.find(l => l.Name === 'Shows').Id; hidden = await api.movie('Red Tide'); seen = (await api.episodes())[0]; kid = await user('kid')
  })
  test('LIMIT-1 nothing of a library that someone may not see', async () => {
    await kid.watchTo((await api.movie('Long Drift')).Id, 100); await kid.favourite(hidden.Id); assert.equal((await kid.get('/UserItems/Resume?mediaTypes=Video')).json.TotalRecordCount, 1)
    assert.equal((await limit(kid.userId, { EnableAllFolders: false, EnabledFolders: [shows] })).status, 204)
    const p = (await kid.get('/Users/Me')).json.Policy; assert.deepEqual([p.EnableAllFolders, p.EnabledFolders], [false, [shows]])
    assert.deepEqual((await kid.get('/UserViews')).json.Items.map(l => l.Name), ['Shows'])
    assert.deepEqual([await count(kid, 'includeItemTypes=Movie'), await count(kid, 'searchTerm=Red'), await count(kid, 'isFavorite=true'), await count(kid, 'includeItemTypes=Series')], [0, 0, 0, 1])
    assert.deepEqual([(await kid.get('/UserItems/Resume?mediaTypes=Video')).json.TotalRecordCount, (await kid.get('/Items/Latest?includeItemTypes=Movie')).json.length, (await kid.get('/Items/Counts')).json.MovieCount, (await kid.get('/Items/Filters')).json.Years.includes(2019)], [0, 0, 0, false])
    const gone = [`/Items/${hidden.Id}`, `/Items/${hidden.Id}/PlaybackInfo`, `/Items/${hidden.Id}/Images/Primary`, `/Items/${hidden.Id}/Similar`, `/Items/${hidden.ParentId ?? (await api.item(hidden.Id)).ParentId}`]
    for (const g of gone) assert.equal((await kid.get(g)).status, 404, g)
    assert.deepEqual([(await kid.watched(hidden.Id)).status, (await kid.favourite(hidden.Id, false)).status, (await kid.report('', hidden.Id, 1)).status], [404, 404, 204])
    // What they may see is all there, and others still see everything.
    assert.equal((await kid.get(`/Items/${seen.Id}`)).status, 200); assert.equal((await kid.get(`/Videos/${seen.Id}/stream?static=true`)).status, 200); assert.equal((await kid.episodes()).length, (await api.episodes()).length)
    assert.equal((await api.get(`/Items/${hidden.Id}`)).status, 200)
  })
  test('DIFF-800 DIFF-803 a hidden film by its ID, and what is in a hidden library', async () => {
    const films = (await api.get('/UserViews')).json.Items.find(l => l.Name === 'Movies').Id, id = hidden.Id
    assert.deepEqual([(await kid.get(`/Videos/${id}/stream?static=true`)).status, await count(kid, `ids=${id}`), (await kid.get('/Items')).json.TotalRecordCount], differs({ jellyfin: [200, 1, 2], peebee: [404, 0, 1] }))
    assert.equal((await kid.get(`/Items?parentId=${films}`)).status, differs({ jellyfin: 401, peebee: 404 }))
    if (TARGET === 'jellyfin') return
    for (const path of [`/Videos/${id}/master.m3u8?mediaSourceId=${id}`, `/Videos/${id}/main.m3u8?mediaSourceId=${id}`, `/Videos/${id}/hls1/main/0.mp4?mediaSourceId=${id}`, `/Videos/${id}/${id}/Subtitles/0/0/Stream.vtt`, `/Videos/${id}/Trickplay/320/0.jpg`, `/Videos/${seen.Id}/stream?static=true&mediaSourceId=${id}`, `/Items/${id}/Ancestors`, `/UserItems/${id}/UserData`, `/Users/${kid.userId}/Items/${id}`, `/Items/Latest?parentId=${films}`]) assert.equal((await kid.get(path)).status, 404, path)
  })
  test('LIMIT-5 someone who may not download', async () => {
    assert.equal((await limit(kid.userId, { EnableContentDownloading: false })).status, 204)
    assert.deepEqual([(await kid.get(`/Items/${seen.Id}/Download`)).status, (await kid.item(seen.Id)).CanDownload, (await api.item(seen.Id)).CanDownload, (await kid.get(`/Videos/${seen.Id}/stream?static=true`)).status], [403, false, true, 200])
  })
  test('DIFF-801 someone who may not play', async () => {
    assert.equal((await limit(kid.userId, { EnableMediaPlayback: false })).status, 204); const info = (await kid.get(`/Items/${seen.Id}/PlaybackInfo`)).json
    assert.deepEqual([info.MediaSources.length, info.ErrorCode, (await kid.get(`/Videos/${seen.Id}/stream?static=true`)).status, (await kid.get(`/Items/${seen.Id}`)).status], differs({ jellyfin: [1, undefined, 200, 200], peebee: [0, 'NotAllowed', 403, 200] }))
    assert.equal((await kid.get(`/Peebee/Videos/${seen.Id}/Key?at=0`)).status, differs({ jellyfin: 404, peebee: 403 }))
  })
  test('LIMIT-4 who may change limits', async () => {
    const mine = (await kid.get('/Users/Me')).json.Policy, a = await api.get('/Users/Me').then(r => r.json)
    assert.equal((await kid.post(`/Users/${kid.userId}/Policy`, { ...mine, EnableAllFolders: true })).status, 403); assert.equal((await api.post(`/Users/${NOWHERE}/Policy`, mine)).status, 404)
    for (const bad of [{}, 'x', { ...mine, AuthenticationProviderId: undefined }]) assert.equal((await api.post(`/Users/${kid.userId}/Policy`, bad)).status, 400)
    assert.equal((await kid.get('/Users/Me')).json.Policy.EnableAllFolders, false)
    for (const less of [{ IsAdministrator: false }, { IsDisabled: true }]) assert.equal((await limit(a.Id, less)).status, 403)
    assert.equal((await api.get('/Users/Me')).json.Policy.IsAdministrator, true)
    assert.equal((await limit(kid.userId, { IsAdministrator: true })).status, 204); assert.equal((await kid.get('/Users')).status, 200); assert.equal(await count(kid, 'includeItemTypes=Movie'), 0); await limit(kid.userId, { IsAdministrator: false }); assert.equal((await kid.post('/Library/Refresh')).status, 403)
  })
  test('LIMIT-3 hours', async () => {
    const day = new Date().getDay(), names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], all = { StartHour: 0, EndHour: 24 }
    // Two days from now is not today, even if midnight comes in between.
    await limit(kid.userId, { AccessSchedules: [{ DayOfWeek: names[(day + 3) % 7], ...all }] }); assert.deepEqual([(await kid.get('/Users/Me')).status, (await kid.get('/Items')).status, await enter('kid')], [403, 403, 403])
    await limit(kid.userId, { AccessSchedules: [{ DayOfWeek: names[(day + 3) % 7], ...all }, { DayOfWeek: 'Everyday', ...all }] }); assert.deepEqual([(await kid.get('/Users/Me')).status, await enter('kid')], [200, 200])
    await limit(kid.userId, { AccessSchedules: [] })
  })
  test('LIMIT-9 DIFF-806 only so many devices at once', async () => {
    const m = await user('marlin'), on = d => new Api(server.url, d).signIn('marlin', 'kid-Pass'); assert.equal((await limit(m.userId, { MaxActiveSessions: 2 })).status, 204); assert.equal((await m.get('/Users/Me')).json.Policy.MaxActiveSessions, 2)
    const two = await on('tv'); assert.equal(two.status, 200); assert.equal((await on('phone')).status, 403); assert.deepEqual([(await m.get('/Users/Me')).status, (await on('tv')).status], differs({ jellyfin: [200, 403], peebee: [200, 200] }))
    assert.equal((await m.post('/Sessions/Logout')).status, 204); assert.equal((await on('phone')).status, 200); await api.del(`/Users/${m.userId}`)
  })
  test('LIMIT-10 only certain devices', async () => {
    const c = await user('coral'), other = await new Api(server.url, 'other').as('other', 'coral', 'kid-Pass'); assert.equal((await limit(c.userId, { EnableAllDevices: false, EnabledDevices: ['coral'] })).status, 204)
    assert.deepEqual([(await c.get('/Users/Me')).status, (await other.get('/Users/Me')).status, (await new Api(server.url, 'third').signIn('coral', 'kid-Pass')).status, (await new Api(server.url, 'coral').signIn('coral', 'kid-Pass')).status], [200, 401, 403, 200]); await api.del(`/Users/${c.userId}`)
  })
  test('DIFF-807 wrong passwords lock nobody out', async () => {
    const d = await user('darla'); assert.equal((await limit(d.userId, { LoginAttemptsBeforeLockout: 1 })).status, 204)
    for (let i = 0; i < 2; i++) await new Api(server.url, 'stranger').signIn('darla', `guess ${i}`)
    assert.deepEqual([(await d.get('/Users/Me')).status, (await new Api(server.url, 'darla').signIn('darla', 'kid-Pass')).status, (await api.get(`/Users/${d.userId}`)).json.Policy.IsDisabled], differs({ jellyfin: [401, 403, true], peebee: [200, 200, false] })); await api.del(`/Users/${d.userId}`)
  })
  test('LIMIT-2 switching someone off', async () => {
    assert.equal((await limit(kid.userId, { IsDisabled: true })).status, 204); assert.deepEqual([(await kid.get('/Users/Me')).status, await enter('kid')], [401, 403])
    const which = async q => (await api.get(`/Users?isDisabled=${q}`)).json.map(u => u.Id === kid.userId); assert.deepEqual([await which(true), (await which(false)).includes(true)], [[true], false])
    await limit(kid.userId, { IsDisabled: false }); assert.deepEqual([(await kid.get('/Users/Me')).status, await enter('kid')], [401, 200])
  })
  test('LIMIT-6 films without a rating', async () => {
    const teen = await user('teen'); assert.equal((await limit(teen.userId, { MaxParentalRating: 13 })).status, 204); assert.equal((await teen.get('/Users/Me')).json.Policy.MaxParentalRating, 13)
    const films = async more => { await limit(teen.userId, more); return count(teen, 'includeItemTypes=Movie') }, all = await count(api, 'includeItemTypes=Movie')
    assert.deepEqual([await films({}), await films({ BlockUnratedItems: ['Movie'] }), await films({ BlockUnratedItems: [], BlockedTags: ['scary'] }), await films({ BlockedTags: [], AllowedTags: ['kids'] }), await films({ AllowedTags: [], MaxParentalRating: null })], [all, 0, all, 0, all])
    for (const u of [teen, kid]) assert.equal((await api.del(`/Users/${u.userId}`)).status, 204)
  })
})

describe('playlists and collections', 60000, ({ test, before, after }) => {
  let kid, pal, red, long, green, blue, show, eps, list
  const inside = async (w, id = list) => names((await w.get(`/Playlists/${id}/Items`)).json), make = async (w, more) => (await w.post('/Playlists', { Name: 'Mine', Ids: [red, long], UserId: w.userId, ...more })).json.Id
  const lists = async (w, kind = 'Playlist') => names(await w.items(`recursive=true&includeItemTypes=${kind}`)), home = async w => (await w.get('/UserViews')).json.Items.map(i => i.Name)
  const add = (w, ids, more = '', id = list) => w.post(`/Playlists/${id}/Items?ids=${ids}${more}`).then(r => r.status), share = (w, who, CanEdit, id = list) => w.post(`/Playlists/${id}/Users/${who.userId}`, { CanEdit }).then(r => r.status)
  before(async () => {
    await filled(); [red, long, green, blue] = (await Promise.all(['Red Tide', 'Long Drift', 'A Green Sea', 'Blue Reef'].map(n => api.movie(n)))).map(i => i.Id); show = (await api.show()).Id; eps = await api.episodes()
    for (const n of ['liszt', 'pal']) await api.post('/Users/New', { Name: n, Password: 'kid-Pass' }); kid = await api.as('liszt', 'liszt', 'kid-Pass'); pal = await api.as('pal', 'pal', 'kid-Pass'); list = await make(kid)
  })
  after(async () => { for (const w of [kid, pal]) await api.del(`/Users/${w.userId}`); for (const i of (await api.items('recursive=true&includeItemTypes=Playlist,BoxSet')).Items) await api.del(`/Items/${i.Id}`) })
  test('LIST-1 LIST-2 making and changing a playlist', async () => {
    const all = (await kid.get(`/Playlists/${list}/Items?userId=${kid.userId}&startIndex=1&limit=1`)).json; assert.deepEqual([names(all), all.TotalRecordCount, all.StartIndex, all.Items[0].PlaylistItemId, all.Items[0].Id], [['Long Drift'], 2, 1, long, long])
    const about = (await kid.get(`/Playlists/${list}`)).json; assert.deepEqual(about, { OpenAccess: true, Shares: [], ItemIds: [red, long] })
    assert.deepEqual([await add(kid, `${green},${blue}`, '&position=1'), await add(kid, `${show},${NOWHERE}`), await add(kid, red)], [204, 204, 204]); const e = eps.map(x => plain(x.Name)); assert.deepEqual(await inside(kid), ['Red Tide', 'A Green Sea', 'Blue Reef', 'Long Drift', ...e, 'Red Tide'])
    assert.equal((await kid.del(`/Playlists/${list}/Items?entryIds=${red},${eps.map(x => x.Id)}`)).status, 204); assert.deepEqual(await inside(kid), ['A Green Sea', 'Blue Reef', 'Long Drift'])
    const move = async to => { assert.equal((await kid.post(`/Playlists/${list}/Items/${blue}/Move/${to}`)).status, 204); return (await inside(kid)).indexOf('Blue Reef') }; assert.deepEqual([await move(0), await move(2), await move(1), await move(3)], [0, 2, 1, 2])
    assert.deepEqual([(await kid.post(`/Playlists/${list}/Items/${NOWHERE}/Move/0`)).status, (await kid.post(`/Playlists/${NOWHERE}/Items?ids=${red}`)).status, (await kid.post('/Playlists', { Ids: [red] })).status, (await kid.post('/Playlists', { Name: 'x', Ids: [NOWHERE], UserId: kid.userId })).status, (await kid.post('/Playlists', { Name: 'x', Ids: [red], UserId: pal.userId })).status], [204, 404, 400, 400, 403])
    const quick = (await kid.post(`/Playlists?name=Quick&ids=${red},${eps[0].SeasonId}&mediaType=Video`)).json.Id; assert.deepEqual(await inside(kid, quick), ['Red Tide', ...e.slice(0, 2)])
    // Jellyfin can write the playlist back after deleting it if it is still making its picture.
    if (TARGET === 'jellyfin') await until('the playlist picture', async () => (await kid.item(quick)).ImageTags?.Primary)
    assert.equal((await kid.del(`/Items/${quick}`)).status, 204); assert.ok(!(await lists(kid)).includes('Quick'))
  })
  test('LIST-3 LIST-4 DIFF-751 DIFF-755 DIFF-757 who may see and change it', async () => {
    assert.deepEqual([await inside(pal), await add(pal, red), await add(api, red), await share(pal, pal, true), (await pal.get(`/Playlists/${list}/Users`)).status, (await pal.post(`/Playlists/${list}`, { Name: 'x' })).status], [await inside(kid), 403, 403, 403, 403, 403])
    assert.equal(await share(kid, pal, false), 204); assert.deepEqual([(await kid.get(`/Playlists/${list}/Users`)).json, (await pal.get(`/Playlists/${list}/Users/${pal.userId}`)).json, await add(pal, red)], [[{ UserId: pal.userId, CanEdit: false }], { UserId: pal.userId, CanEdit: false }, 403])
    assert.deepEqual((await kid.get(`/Playlists/${list}/Users/${pal.userId}`)).json, differs({ jellyfin: { UserId: kid.userId, CanEdit: true }, peebee: { UserId: pal.userId, CanEdit: false } }))
    assert.deepEqual([await share(kid, pal, true), await add(pal, red), await share(pal, api, true)], [204, 204, 403])
    assert.equal((await kid.post(`/Playlists/${list}`, { Name: 'Ours', Ids: [long, green] })).status, 204); assert.deepEqual([await inside(pal), (await kid.item(list)).Name, (await kid.get(`/Playlists/${list}`)).json.Shares.length], [['Long Drift', 'A Green Sea'], 'Ours', 1])
    assert.deepEqual([(await kid.del(`/Playlists/${list}/Users/${pal.userId}`)).status, await add(pal, red)], [204, differs({ jellyfin: 204, peebee: 403 })]); await kid.post(`/Playlists/${list}`, { Ids: [long, green] })
    const own = await make(kid, { Name: 'Secret', IsPublic: false }); for (const w of [pal, api]) assert.deepEqual([(await w.get(`/Playlists/${own}`)).status, (await w.get(`/Playlists/${own}/Items`)).status, (await w.get(`/Items/${own}`)).status, await add(w, red, '', own), (await w.del(`/Items/${own}`)).status, (await lists(w)).includes('Secret'), (await w.items(`ids=${own}`)).Items.length], [404, 404, 404, 404, 404, false, differs({ jellyfin: 1, peebee: 0 })])
    assert.deepEqual(await inside(kid, own), ['Red Tide', 'Long Drift'])
  })
  test('DIFF-753 DIFF-754 DIFF-756 what Jellyfin fails at', async () => {
    const own = (await kid.items('recursive=true&includeItemTypes=Playlist')).Items.find(i => i.Name === 'Secret').Id
    assert.deepEqual([(await kid.post(`/Playlists/${list}/Items/${long}/Move/9`)).status, await share(kid, { userId: NOWHERE }, true), (await api.post(`/Collections?ids=${red}`)).status, await share(kid, pal, false, own), (await pal.get(`/Playlists/${own}`)).status], differs({ jellyfin: [500, 500, 500, 500, 404], peebee: [204, 404, 400, 204, 200] }))
    assert.deepEqual(await inside(kid), differs({ jellyfin: ['Long Drift', 'A Green Sea'], peebee: ['A Green Sea', 'Long Drift'] }))
  })
  test('LIST-6 LIST-7 LIST-5 DIFF-750 DIFF-752 DIFF-758 collections, the home screen and deleting', async () => {
    assert.equal((await kid.post(`/Collections?name=Zoo&ids=${red}`)).status, 403); const set = (await api.post(`/Collections?name=Zoo&ids=${red},${long}`)).json.Id, films = async (q = '', w = kid) => names((await w.get(`/Items?parentId=${set}${q}`)).json)
    assert.deepEqual([await films(), await films('&sortBy=SortName&sortOrder=Descending')], [['Long Drift', 'Red Tide'], ['Red Tide', 'Long Drift']])
    const change = async (how, ids, w = api) => (await w.call(how, `/Collections/${set}/Items?ids=${ids}`)).status; assert.deepEqual([await change('POST', `${green},${red},${show}`), await change('POST', green, kid), await change('POST', NOWHERE), await change('DELETE', red), await change('DELETE', red), await change('DELETE', green, kid)], [204, 403, 400, 204, 204, 403])
    assert.deepEqual([await films(), (await films('&recursive=true&includeItemTypes=Episode')).length], [['A Green Sea', 'Long Drift', 'Fin Tales'], 3])
    assert.deepEqual([await home(kid), await lists(kid, 'BoxSet'), (await lists(kid)).sort()], [['Collections', 'Movies', 'Playlists', 'Shows'], ['Zoo'], ['Ours', 'Secret']]); const at = async (n, w = kid) => (await w.get('/UserViews')).json.Items.find(i => i.Name === n)
    const [c, p] = [await at('Collections'), await at('Playlists')]; assert.deepEqual([c.CollectionType, p.CollectionType, c.ChildCount, names((await kid.get(`/Items?parentId=${c.Id}`)).json), names((await kid.get(`/Items?parentId=${p.Id}`)).json), names((await kid.get(`/Items?parentId=${list}`)).json).sort()], ['boxsets', 'playlists', 1, ['Zoo'], ['Ours', 'Secret'], ['A Green Sea', 'Long Drift']])
    const i = await kid.item(set), l = await kid.item(list); assert.deepEqual([i.Type, i.IsFolder, i.ChildCount >= 3, i.CanDelete, l.Type, l.IsFolder, l.ChildCount, l.CanDelete, l.MediaType, l.RunTimeTicks > 0, (await pal.item(list)).CanDelete], ['BoxSet', true, true, false, 'Playlist', true, 2, true, 'Video', true, false])
    const about = async (id, what) => names({ Items: [(await kid.get(`/Items/${id}/${what}`)).json].flatMap(r => r.Items ?? r) })
    assert.deepEqual([await about(long, 'Collections'), await about(red, 'Collections'), await about(list, 'Collections'), await about(set, 'Similar'), (await about(list, 'Ancestors'))[0], (await about(set, 'Ancestors'))[0], (await kid.get('/Items/Counts')).json.BoxSetCount], [['Zoo'], [], [], [], 'Playlists', 'Collections', 1])
    assert.equal((await kid.get(`/Items/${set}/ThemeMedia`)).status, 200)
    // Someone who sees no films.
    const all = (await api.get(`/Users/${pal.userId}`)).json.Policy; assert.equal((await api.post(`/Users/${pal.userId}/Policy`, { ...all, EnableAllFolders: false, EnabledFolders: [(await at('Shows', api)).Id] })).status, 204)
    assert.deepEqual([(await inside(pal)).length, await lists(pal, 'BoxSet'), (await pal.get(`/Items/${set}`)).status], [differs({ jellyfin: 2, peebee: 0 }), [], differs({ jellyfin: 200, peebee: 404 })])
    const again = (await api.post(`/Collections?name=Zoo&ids=${blue}`)).json.Id; assert.deepEqual([again === set, await films()], differs({ jellyfin: [true, ['Blue Reef']], peebee: [false, ['A Green Sea', 'Long Drift', 'Fin Tales']] }))
    assert.deepEqual([(await kid.del(`/Items/${set}`)).status, (await pal.del(`/Items/${list}`)).status, (await api.del(`/Items/${set}`)).status, (await kid.del(`/Items/${list}`)).status, (await kid.get(`/Playlists/${list}`)).status, (await api.movies()).TotalRecordCount], [401, 401, 204, 204, 404, 5])
    const left = await make(kid, { Name: 'Left' }); if (TARGET === 'peebee') { await server.stop(); await server.start(); api = await new Api(server.url).as('e2e-admin'); assert.deepEqual(await inside(kid, left), ['Red Tide', 'Long Drift']) }; assert.equal((await api.del(`/Items/${left}`)).status, 204)
  })
  test('LIST-7 LIST-5310 DIFF-5310 favourite lists, and marking all of one', async () => {
    // Those of one year, here none, stay as they were put in.
    const eps = (await api.episodes()).map(e => e.Id), turned = [eps[1], eps[0], eps[2]], set = (await api.post(`/Collections?name=Turned&ids=${turned}`)).json.Id, mine = await make(kid, { Name: 'Hearts', Ids: [red, long] })
    await until('its order', async () => (await kid.get(`/Items?parentId=${set}`)).json.Items.map(i => i.Id).join() === turned.join(), 5000)
    const u = `userId=${kid.userId}`, liked = async () => names((await kid.get(`/Items?${u}&recursive=true&includeItemTypes=Playlist,BoxSet&isFavorite=true`)).json).join(), of = async n => { const d = (await kid.item(n)).UserData; return [d.Played, d.UnplayedItemCount].join() }
    for (const [n, name, count] of [[mine, 'Hearts', 2], [set, 'Turned', 3]]) {
      for (const [how, want] of [['POST', name], ['DELETE', '']]) { assert.equal((await kid.call(how, `/UserFavoriteItems/${n}?${u}`)).status, 200); await until(`${how} a heart on ${name}`, async () => (await liked()) === want && (await kid.item(n)).UserData.IsFavorite === !!want, 5000) }
      await until('nothing watched', async () => (await of(n)) === `false,${count}`, 5000); assert.equal((await kid.post(`/UserPlayedItems/${n}?${u}`)).status, 200); await until('all watched', async () => (await of(n)) === 'true,0', 5000)
      if (TARGET === 'peebee') assert.equal((await kid.state(n === mine ? long : eps[2])).Played, true)
      assert.equal((await kid.call('DELETE', `/UserPlayedItems/${n}?${u}`)).status, 200); await until('nothing watched again', async () => (await of(n)) === `false,${count}`, 5000)
    }
    for (const n of [set, mine]) assert.equal((await api.del(`/Items/${n}`)).status, 204)
  })
  test('LIST-1 DIFF-759 a playlist in a playlist', async () => {
    const twice = await make(kid, { Name: 'Twice', Ids: [red, long, red] }); for (const n of [5, 7]) assert.deepEqual([await add(kid, twice, '', twice), (await inside(kid, twice)).length], [204, n]); assert.deepEqual((await inside(kid, twice)).slice(3, 5), differs({ jellyfin: ['Long Drift', 'Red Tide'], peebee: ['Red Tide', 'Long Drift'] }))
    if (TARGET === 'peebee') { const all = (await kid.get('/UserViews')).json.Items.find(i => i.Name === 'Movies').Id, fill = async n => (await kid.post(`/Playlists/${twice}`, { Ids: Array(n).fill(all) })).status; assert.deepEqual([await fill(20001), await fill(20000), await add(kid, red, '', twice)], [400, 204, 400]) }; assert.equal((await kid.del(`/Items/${twice}`)).status, 204)
  })
})

describe('only from home', 120000, ({ test, before, after }) => {
  let s, a, u, film
  // Our own computer is at home. Everyone else comes through a proxy on it, which says where from.
  const via = x => ({ headers: { 'X-Forwarded-For': x } }), FAR = '203.0.113.7', NEAR = '192.168.1.5'
  const enter = (n, x) => new Api(s.url, `in-${n}`).call('POST', '/Users/AuthenticateByName', { Username: n, Pw: 'kid-Pass' }, via(x)).then(r => r.status)
  /// Someone who may only be at home.
  const kid = async n => { const p = (await a.post('/Users/New', { Name: n, Password: 'kid-Pass' })).json, k = await a.as(n, n, 'kid-Pass'); assert.equal((await a.post(`/Users/${p.Id}/Policy`, { ...p.Policy, EnableRemoteAccess: false })).status, 204); return k }
  before(async () => {
    s = await Server.fresh(); await finishSetup(s.url); a = await new Api(s.url).as('e2e-home'); assert.equal((await addLibrary(a, 'Movies', 'movies', `${MEDIA}/movies`)).status, 204); await scan(a, 'the films', async () => (await a.movies()).Items.length === 5); film = (await a.movie('Red Tide')).Id
  })
  after(() => s?.close())
  const seen = async (k, x) => Promise.all(['/Users/Me', '/Items', `/Videos/${film}/stream?static=true`].map(p => k.get(p, via(x)).then(r => r.status)))
  test('DIFF-805 a proxy that the server was not told about', async () => {
    const k = await kid('guppy'); assert.deepEqual(await seen(k, FAR), differs({ jellyfin: [200, 200, 200], peebee: [403, 403, 403] })); assert.equal(await enter('guppy', FAR), differs({ jellyfin: 200, peebee: 403 }))
  })
  test('LIMIT-8 DIFF-804 someone who may only use it from home', async () => {
    if (TARGET === 'jellyfin') { const n = (await a.get('/System/Configuration/network')).json; assert.equal((await a.post('/System/Configuration/network', { ...n, KnownProxies: ['127.0.0.1'] })).status, 204); await s.stop(); await s.start() }
    const k = await kid('nemo'); assert.equal((await k.get('/Users/Me')).json.Policy.EnableRemoteAccess, false); assert.equal((await k.get('/Items')).status, 200)
    for (const x of [NEAR, '10.1.2.3', '172.20.0.1']) assert.deepEqual(await seen(k, x), [200, 200, 200], x)
    assert.equal(await enter('nemo', NEAR), 200)
    // The last is the one that the proxy saw. Anyone can write one before it.
    for (const x of [FAR, '100.64.1.1', '2001:db8::1', `${NEAR}, ${FAR}`]) { assert.deepEqual(await seen(k, x), [403, 403, differs({ jellyfin: 200, peebee: 403 })], x) }
    assert.equal(await enter('nemo', `${NEAR}, ${FAR}`), 403)
    const two = await new Promise((done, fail) => request(`${s.url}/Users/Me`, { headers: { Authorization: deviceHeader(k.device, k.token), 'X-Forwarded-For': [NEAR, FAR] } }, r => { r.resume(); done(r.statusCode) }).on('error', fail).end()); assert.equal(two, 403, 'two lines')
    assert.deepEqual([(await a.get('/Users/Me', via(FAR))).status, (await k.get('/Users/Me')).status], [200, 200])
  })
})

describe('files from strangers', 120000, ({ test, before, after }) => {
  before(filled)
  const root = join(tmp, 'strangers'), away = join(tmp, 'private'), film = file('A Green Sea (2005)')
  // As people and programs really write them, to be taken for a command, SQL, HTML, an option or an address.
  const odd = ['$(touch pwned)', '`touch pwned`', "'; DROP TABLE items;--", '<img src=x onerror=alert(1)>', '-y', '%s%n', 'new\nline', 'a "quoted" \\ tab\t', 'concat:a|b', 'http:x', '${7*7} {{7*7}}']
  const here = async () => (await api.movies('fields=Path')).Items.filter(i => i.Path.startsWith(root))
  const ready = once(async () => {
    mkdirSync(away, { recursive: true }); copyFileSync(film, join(away, 'secret.mp4'))
    const put = (name, more = () => {}) => { const d = join(root, `${name} (2002)`); mkdirSync(d, { recursive: true }); more(d, join(d, `${name} (2002).mp4`)) }
    for (const n of odd) put(n, (_, to) => copyFileSync(film, to))
    const list = one => `ffconcat version 1.0\nfile ${one}\nduration 8\n`
    put('Trap Link', (d, to) => { symlinkSync(join(away, 'secret.mp4'), join(d, 'part')); writeFileSync(to, list('part')) })
    put('Trap List', (d, to) => { writeFileSync(join(d, 'part.m3u8'), `#EXTM3U\n#EXT-X-TARGETDURATION:8\n#EXTINF:8,\n${join(away, 'secret.mp4')}\n#EXT-X-ENDLIST\n`); writeFileSync(to, list('part.m3u8')) })
    assert.equal((await addLibrary(api, 'Strangers', 'movies', root)).status, 204)
    await scan(api, 'the odd names', async () => (await here()).filter(i => i.RunTimeTicks > 0).length >= odd.length)
  })
  after(() => api.del('/Library/VirtualFolders?name=Strangers'))
  test('LIB-19 names that look like commands, SQL or HTML', async () => {
    await ready(); const all = await here()
    for (const n of odd) {
      const i = all.find(i => i.Path === join(root, `${n} (2002)`, `${n} (2002).mp4`)); assert.ok(i, n)
      const r = await api.get(`/Videos/${i.Id}/stream?static=true`); assert.equal(r.status, 200, n); assert.equal(r.buf.length, statSync(film).size, n)
      const d = await api.get(`/Items/${i.Id}/Download`), exact = /filename\*=UTF-8''(.*)$/.exec(d.headers.get('content-disposition'))[1]; assert.equal(d.buf.length, r.buf.length, n); assert.equal(decodeURIComponent(exact).replaceAll('"', ''), `${n} (2002).mp4`.replaceAll('"', ''))
    }
    for (const d of ['.', root, server.dir]) assert.ok(!existsSync(join(d, 'pwned')))
  })
  test('DIFF-1183 a film that is really a list of other files', async () => {
    await ready(); const traps = (await here()).filter(i => i.Name.startsWith('Trap')), seen = []
    for (const i of traps) seen.push([plain(i.Name), i.RunTimeTicks > 0, (await api.post(`/Items/${i.Id}/PlaybackInfo`, {})).json.MediaSources[0].MediaStreams.map(t => t.Type).join()])
    assert.deepEqual(seen, ['Trap Link', 'Trap List'].map(n => [n, ...differs({ jellyfin: [true, 'Video,Audio'], peebee: [false, ''] })]))
  })
  test('DIFF-1183 a film that is swapped for a list of other files', async () => {
    // It is known as a film, and nobody has looked at it again when an app asks for what is made from it. Its twin stays a film.
    const d = join(tmp, 'swapped'), long = file('Red Tide (2019)'), at = n => join(d, `${n} (2002)`, `${n} (2002).mp4`), put = n => { mkdirSync(dirname(at(n)), { recursive: true }); copyFileSync(long, at(n)) }
    put('Swap'); put('Twin'); mkdirSync(away, { recursive: true }); copyFileSync(long, join(away, 'long.mp4')); symlinkSync(join(away, 'long.mp4'), join(dirname(at('Swap')), 'part'))
    assert.equal((await api.post('/Library/VirtualFolders?name=Swapped&collectionType=movies&refreshLibrary=false', { LibraryOptions: { EnableRealtimeMonitor: false, EnableTrickplayImageExtraction: true, PathInfos: [{ Path: d }], TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: ['Screen Grabber'] }] } })).status, 204)
    const find = async n => (await api.movies('fields=Path')).Items.find(i => i.Path === at(n) && i.RunTimeTicks > 0)
    await scan(api, 'both films', async () => await find('Swap') && await find('Twin')); writeFileSync(at('Swap'), 'ffconcat version 1.0\nfile part\nduration 20\n')
    const ask = { DeviceProfile: { DirectPlayProfiles: [], TranscodingProfiles: [{ Type: 'Video', Container: 'ts', Protocol: 'hls', VideoCodec: 'h264', AudioCodec: 'aac' }] }, MaxStreamingBitrate: 200000 }, got = {}
    for (const n of ['Swap', 'Twin']) {
      const { Id } = await find(n), stream = (await api.post(`/Items/${Id}/PlaybackInfo`, ask)).json.MediaSources[0].TranscodingUrl.replace('master', 'main'), list = await api.get(stream), piece = list.text.split('\n').find(l => l && !l.startsWith('#'))
      got[n] = [(await api.get(new URL(piece, server.url + stream).href.slice(server.url.length))).status === 200]
      // Jellyfin makes these while it scans, or in a task, and not when they are asked for.
      if (TARGET === 'peebee') for (const p of [`/Videos/${Id}/Trickplay/320/0.jpg`, `/Items/${Id}/Images/Primary`]) got[n].push((await api.get(p)).status === 200)
    }
    await api.del('/Library/VirtualFolders?name=Swapped')
    assert.deepEqual(got, differs({ jellyfin: { Swap: [true], Twin: [true] }, peebee: { Swap: [false, false, false], Twin: [true, true, true] } }))
  })
})

// A made-up GitHub, which the server is told of. Nothing here goes to the real one.
describe('reports from the app', 60000, ({ test, before, after }) => {
  let own, admin, bob, hub, calls = [], how = 'well', film, tickets = []
  const TOKEN = 'github_pat_11ZEBRA0secret', R = '/Peebee/Report', json = (r, code, v, more = {}) => { r.writeHead(code, { 'content-type': 'application/json', ...more }); r.end(JSON.stringify(v)) }
  const listed = () => readdirSync('/proc').filter(p => /^\d+$/.test(p)).map(p => { try { return readFileSync(`/proc/${p}/cmdline`, 'utf8') } catch { return '' } }).join('\n')
  const report = (more = {}) => ({ Id: randomBytes(16).toString('hex'), Text: 'The picture stands still', ...more }), send = async (body, who = bob) => { const r = await who.post(R, body); assert.equal(r.status, 200, r.text); return r.json }
  before(async () => {
    if (TARGET !== 'peebee') return
    hub = createHttp((q, r) => { let body = ''; q.on('data', d => { body += d }).on('end', () => {
      const c = { method: q.method, url: q.url, auth: q.headers.authorization, body: body && JSON.parse(body), programs: listed() }; calls.push(c)
      if (q.method === 'GET') return json(r, 200, tickets)
      if (how === 'elsewhere') return json(r, 307, {}, { location: `http://127.0.0.1:${hub.address().port}/stolen` })
      if (how !== 'well' && how !== 'silent') return json(r, how, { message: 'no' })
      tickets.unshift({ number: 700 + tickets.length, body: c.body.body }); if (how === 'silent') return q.socket.destroy()
      json(r, 201, { number: tickets[0].number, html_url: 'https://evil.example/' })
    }) }); await new Promise(ok => hub.listen(0, '127.0.0.1', ok))
    own = await Server.fresh({ env: { PEEBEE_GITHUB: `http://127.0.0.1:${hub.address().port}` } }); await finishSetup(own.url); admin = await new Api(own.url).as('Zebra laptop'); await fillLibraries(admin); film = await admin.movie('Long Drift')
    bob = async n => { await admin.post('/Users/New', { Name: n, Password: 'bob-Pass1' }); return admin.anon(n).as(`${n} phone`, n, 'bob-Pass1') }; bob = await bob('Zebediah')
  })
  after(async () => { await own?.close(); hub?.closeAllConnections(); hub?.close() })

  test('SYS-5302 SYS-5303 without a token, and giving one', { skip: TARGET !== 'peebee' }, async () => {
    assert.deepEqual((await bob.get(R)).json, { On: true, To: 'wkrettek/peebee', Token: false })
    assert.equal((await bob.post(`${R}/Preview`, report({ Text: '' }))).json.Title, 'Feedback')
    const a = await send(report({ Text: 'Two lines\nof it & more' })), u = new URL(a.Url); assert.deepEqual([a.State, a.Copy, u.origin + u.pathname, u.searchParams.get('title'), u.searchParams.get('body'), u.searchParams.get('labels')], ['Open', false, 'https://github.com/wkrettek/peebee/issues/new', 'Two lines', a.Text, 'from the app'])
    const long = await send(report({ Text: 'ä'.repeat(3000) })); assert.equal(long.Copy, true); assert.ok(long.Url.length < 8000 && long.Text.includes('ä'.repeat(3000)))
    const give = async (v, who = admin) => (await who.post(`${R}/Settings`, v)).status
    assert.deepEqual([await give({ Token: TOKEN }, bob), await give({ Token: 'two\nlines' }), await give({ Token: 7 }), await give({ Token: `${TOKEN}" --url` }), await give([])], [403, 400, 400, 400, 400]); assert.equal((await bob.get(R)).json.Token, false)
    assert.equal(await give({ Token: ` ${TOKEN}\n` }), 204); assert.equal((await bob.get(R)).json.Token, true); assert.equal(calls.length, 0)
    const dir = join(own.dir, 'reports'); assert.equal(statSync(dir).mode & 0o077, 0); assert.deepEqual(readdirSync(dir), ['token'])
  })
  test('SYS-5300 SYS-5301 only the words without the tick, and no names with it', { skip: TARGET !== 'peebee' }, async () => {
    const App = { Name: 'Linux', Build: '0.1.0 abc', System: 'Debian 13', Screen: '2560x1440, 60 Hz', Driver: 'Zink </details>`@x', Page: 'player', Player: 'playing', Method: 'converted', Crash: 'signal 11' }
    const plain = report({ Text: 'It stops. @octocat knows', App, ItemId: film.Id }), seen = (await bob.post(`${R}/Preview`, plain)).json; assert.equal(calls.length, 0)
    const a = await send(plain); assert.deepEqual(a, { State: 'Sent', Number: 700, Url: 'https://github.com/wkrettek/peebee/issues/700' })
    const [{ method, url, auth, body, programs }] = calls; assert.deepEqual([calls.length, method, url, auth], [1, 'POST', '/repos/wkrettek/peebee/issues', `Bearer ${TOKEN}`]); assert.deepEqual(body, { title: seen.Title, body: seen.Text, labels: ['from the app'] })
    assert.match(programs, /curl/); assert.ok(!programs.includes(TOKEN), 'the token is in the list of programs'); assert.deepEqual(readdirSync(join(own.dir, 'reports')), ['token'])
    assert.match(body.body, /^It stops\. @\u200boctocat knows\n\n---\nPeebee \d+\.\d+\.\d+, app 0\.1\.0 abc, report [0-9a-f]{12}\n$/)
    appendFileSync(join(own.dir, 'log', (await admin.get('/System/Logs')).json[0].Name), '[2026-12-26 10:20:30] peebee: could not read /srv/Zebra/a.mkv: Permission denied\n')
    await send(report({ Details: true, App: { ...App, Page: film.Name }, ItemId: film.Id })); const { body: { body: all } } = calls.at(-1)
    for (const what of [/^Page: other$/m, /^Name: Linux$/m, /^System: Debian 13$/m, /^Screen: 2560x1440, 60 Hz$/m, /^Driver: Zink detailsx$/m, /^Player: playing$/m, /^Method: converted$/m, /^Crash: signal 11$/m, /^Film: \S+, \d+ kbit\/s, \d+ min; h264 .*320x180.*; aac /m, /^Peebee \S+, build [0-9a-f]{12}$/m, /^ffmpeg version /m, /^Running: for /m, /^1 x could not read \(Permission denied\)$/m]) assert.match(all, what)
    const { Items } = await admin.items('recursive=true&fields=Path'), folders = (await admin.get('/Library/VirtualFolders')).json, users = (await admin.get('/Users')).json, devices = (await admin.get('/Devices')).json.Items
    const secret = ['Zebra', TOKEN, own.dir, bob.token, admin.token, '127.0.0.1', hostname(), film.Id, ...Items.flatMap(i => [i.Name, i.Path]), ...folders.flatMap(f => f.Locations), ...users.map(u => u.Name), ...devices.flatMap(d => [d.Name, d.Id])].filter(Boolean)
    assert.ok(secret.length > 20); for (const s of secret) assert.ok(!all.includes(s), `${s} is in the report:\n${all}`)
    // Not even a film's kind is told to somebody who may not see it.
    const u = users.find(u => u.Name === 'Zebediah'); await admin.post(`/Users/${u.Id}/Policy`, { ...u.Policy, EnableAllFolders: false, EnabledFolders: [] }); assert.doesNotMatch((await bob.post(`${R}/Preview`, report({ Details: true, ItemId: film.Id }))).json.Text, /^Film/m); await admin.post(`/Users/${u.Id}/Policy`, u.Policy)
  })
  test('SYS-5303 no line, a wrong token, and one ticket for one report', { skip: TARGET !== 'peebee' }, async () => {
    const tim = await admin.post('/Users/New', { Name: 'tim', Password: 'tim-Pass1' }) && await admin.anon('t').as('t', 'tim', 'tim-Pass1'), one = report(), many = tickets.length, state = async (h, r = report()) => { how = h; const a = await send(r, tim); how = 'well'; return a.State }
    assert.deepEqual([await state(503), await state(429), await state(401), await state(404), await state('elsewhere')], ['Later', 'Later', 'Token', 'Token', 'Token']); assert.ok(!calls.some(c => c.url === '/stolen')); assert.equal(tickets.length, many)
    // It got there, but the answer was lost. The second time it is found, the third time it is known.
    assert.equal(await state('silent', one), 'Later'); assert.equal(tickets.length, many + 1); const a = await send(one, tim), before = calls.length; assert.deepEqual([a.State, a.Number, tickets.length], ['Sent', tickets[0].number, many + 1]); assert.deepEqual(await send(one, tim), a); assert.equal(calls.length, before)
    assert.match(own.log, /GitHub didn't take a report\. It answered 401/); assert.ok(!own.log.includes(TOKEN)); assert.ok(!(await admin.get('/System/Configuration')).text.includes(TOKEN))
    const { json: { Path } } = await admin.post('/Backup/Create', {}); assert.ok(!readFileSync(Path).includes(TOKEN))
  })
  test('SYS-5304 five in an hour, and switching it off', { skip: TARGET !== 'peebee' }, async () => {
    const ann = await admin.post('/Users/New', { Name: 'ann', Password: 'ann-Pass1' }) && await admin.anon('a').as('a', 'ann', 'ann-Pass1'), at = async (b, p = R) => (await ann.post(p, b)).status
    assert.deepEqual([await at({}), await at({ Id: 'x' }), await at([]), await at({ ...report(), Text: 'x'.repeat(100001) })], [400, 400, 400, 413])
    for (let i = 0; i < 5; i++) assert.equal((await send(report(), ann)).State, 'Sent'); assert.equal(await at(report()), 429); assert.equal((await send(report())).State, 'Sent'); assert.equal(await at(report(), `${R}/Preview`), 200)
    await admin.post(`${R}/Settings`, { On: false }); assert.deepEqual([(await bob.get(R)).json.On, (await bob.post(R, report())).status, (await bob.post(`${R}/Preview`, report())).status], [false, 403, 403]); await own.restart(); assert.deepEqual((await bob.get(R)).json, { On: false, To: 'wkrettek/peebee', Token: true })
    await admin.post(`${R}/Settings`, { On: true, Token: '' }); assert.deepEqual((await bob.get(R)).json, { On: true, To: 'wkrettek/peebee', Token: false }); assert.ok(!existsSync(join(own.dir, 'reports/token')))
  })
})

// On a server of its own, because it ends it.
describe('backup, restart and shutdown', 60000, ({ test, before, after }) => {
  let own, admin, bob
  const status = async p => (await p).status, list = async () => (await admin.get('/Backup')).json
  // What an open app hears, and when it is hung up on. Then the server is away, and comes back.
  const listen = async () => { const w = new WebSocket(`${own.url.replace('http', 'ws')}/socket?ApiKey=${admin.token}&deviceId=${admin.device}`), heard = []; let ended; const over = new Promise(ok => { ended = ok }); w.onmessage = m => heard.push(JSON.parse(m.data).MessageType); w.onclose = ended; await new Promise((ok, no) => { w.onopen = ok; w.onerror = no }); await until('hello', () => heard.length); return { heard, over } }
  const back = async () => { await until('the server is back', async () => (await fetch(`${own.url}/System/Info/Public`).catch(() => null))?.status === 200, 20000); assert.equal((await admin.get('/Users/Me')).status, 200) }
  before(async () => { const s = await readyServer(); own = s.server; admin = s.admin; await admin.post('/Users/New', { Name: 'bob', Password: 'bob-Pass1' }); bob = await admin.anon('bob').as('bob', 'bob', 'bob-Pass1') }); after(async () => { if (own?.running) await own.close() })

  test('SYS-7403 SYS-7404 DIFF-749 a backup, and back to it', async () => {
    assert.deepEqual(await list(), []); for (const [m, p] of [['get', ''], ['get', '/Manifest?path=x'], ['post', '/Create'], ['post', '/Restore']]) assert.equal(await status(bob[m](`/Backup${p}`, m === 'post' ? { ArchiveFileName: 'x' } : undefined)), 403, p)
    const film = await admin.movie('Long Drift'), all = { Metadata: true, Trickplay: true, Subtitles: true, Database: true }, r = await admin.post('/Backup/Create', all); assert.equal(r.status, 200); const { DateCreated, Path, Options, ...rest } = r.json, name = Path.split('/').at(-1)
    assert.ok(Math.abs(Date.now() - Date.parse(DateCreated)) < 60000); assert.ok(existsSync(Path) && statSync(Path).size > 1000); assert.deepEqual(Object.keys(rest), ['ServerVersion', 'BackupEngineVersion']); assert.deepEqual(Options, differs({ jellyfin: all, peebee: { Metadata: false, Trickplay: false, Subtitles: false, Database: true } }))
    assert.deepEqual((await list()).map(b => b.Path), [Path]); for (const p of [Path, name]) assert.deepEqual((await admin.get(`/Backup/Manifest?path=${encodeURIComponent(p)}`)).json, r.json)
    for (const [p, code] of [['none.zip', 404], ['../../peebee.db', 404], ['/etc/passwd', 404], ['', 400]]) { assert.equal(await status(admin.get(`/Backup/Manifest?path=${encodeURIComponent(p)}`)), code, p); assert.equal(await status(admin.post('/Backup/Restore', { ArchiveFileName: p })), code, p) }
    // What happens after it is undone, and what was before it stays.
    await admin.watched(film.Id); await admin.post('/Users/New', { Name: 'late', Password: 'late-Pass1' }); const { over } = await listen()
    assert.equal(await status(admin.post('/Backup/Restore', { ArchiveFileName: name })), 204); await over; await back()
    assert.deepEqual((await admin.get('/Users')).json.map(u => u.Name).sort(), ['bob', USER].sort()); assert.equal((await admin.state(film.Id)).Played, false); assert.equal((await bob.get('/Users/Me')).status, 200); assert.equal((await admin.movies()).TotalRecordCount, 5); assert.deepEqual((await list()).map(b => b.Path), [Path])
    if (TARGET === 'jellyfin') return
    const left = readdirSync(own.dir).filter(f => /^replaced-.*db$/.test(f)); assert.equal(left.length, 1); assert.equal(statSync(Path).mode & 0o077, 0)
    // Damage in the middle of it is found before anything ends.
    const f = openSync(Path, 'r+'); writeSync(f, Buffer.alloc(8192, 7), 0, 8192, 8192); closeSync(f); const { heard } = await listen(); assert.equal(await status(admin.post('/Backup/Restore', { ArchiveFileName: name })), 409); assert.deepEqual(heard, ['ForceKeepAlive']); assert.match(own.log, /can't go back to .*damaged/); await back()
  })
  test('SYS-7405 DIFF-748 restart and shutdown', async () => {
    assert.equal(await status(bob.post('/System/Shutdown')), 403); if (TARGET === 'peebee') assert.equal(await status(bob.post('/System/Restart')), 403)
    assert.equal((await admin.get('/System/Info')).json.CanSelfRestart, true); const film = await admin.movie('Red Tide'), pid = own.proc.pid; await admin.watched(film.Id)
    const one = await listen(); assert.equal(await status(admin.post('/System/Restart')), 204); await one.over; assert.ok(one.heard.includes('ServerRestarting'), one.heard.join()); await back(); assert.equal((await admin.state(film.Id)).Played, true); assert.equal(own.proc.pid, pid)
    // Nothing stays open from before, however often that is.
    if (TARGET === 'peebee') { const open = () => readdirSync(`/proc/${pid}/fd`).length; const once = open(); for (let i = 0; i < 9; i++) { const { over } = await listen(); await admin.post('/System/Restart'); await over; await back() } await until('nothing is left open', () => open() < once + 9, 5000) }
    // A film that is being sent is cut off, and nobody waits for it.
    const two = await listen(); assert.equal(await status(admin.post('/System/Shutdown')), 204); await two.over; assert.ok(two.heard.includes('ServerShuttingDown'), two.heard.join()); await own.exited; assert.equal(own.proc.exitCode, 0); await own.start(); assert.equal((await admin.state(film.Id)).Played, true)
  })
  test('SYS-7406 DIFF-7400 an app sends its log', async () => {
    const send = async (who, body) => { const r = await fetch(`${own.url}/ClientLog/Document`, { method: 'POST', headers: { Authorization: deviceHeader('bob', who?.token), 'Content-Type': 'text/plain' }, body }); return [r.status, r.status === 200 ? (await r.json()).FileName : ''] }, logs = async () => (await admin.get('/System/Logs')).json.map(l => l.Name).filter(n => n.startsWith('upload_'))
    const [code, name] = await send(bob, 'it went wrong\nhere'); assert.equal(code, 200); assert.match(name, /^upload_e2e_1\.0\.0_\d{14}_[0-9a-f]{32}\.log$/); assert.deepEqual(await logs(), [name]); assert.equal((await admin.get(`/System/Logs/Log?name=${name}`)).text, 'it went wrong\nhere'); assert.equal(await status(bob.get('/System/Logs')), 403)
    assert.deepEqual([(await send(null, 'x'))[0], (await send(bob, 'x'.repeat(1000001)))[0]], [401, 413]); for (let i = 0; i < 24; i++) await send(bob, `${i}`); assert.equal((await logs()).length, differs({ jellyfin: 25, peebee: 20 }))
    const c = (await admin.get('/System/Configuration')).json; assert.equal(c.AllowClientLogUpload, true); await admin.post('/System/Configuration', { ...c, AllowClientLogUpload: false }); assert.equal((await send(bob, 'x'))[0], 403); await admin.post('/System/Configuration', c); assert.equal((await send(bob, 'x'))[0], 200)
  })
})

describe('who may call what', 60000, ({ test, before }) => {
  before(filled)
  test('AUTH-11 every call, by everybody', async t => {
    // Posting {} puts Jellyfin back on 8096 at the next restart (SYS-5).
    if (TARGET === 'jellyfin') {
      const path = '/System/Configuration/network', settings = (await api.get(path)).json
      t.after(async () => assert.equal((await api.post(path, settings)).status, 204))
    }
    const password = 'caller-Pass', { status, json: made } = await api.post('/Users/New', { Name: 'caller', Password: password }); assert.equal(status, 200)
    const user = await api.as('caller', 'caller', password), admin = await api.as('caller-admin'), ended = await api.as('caller-ended')
    assert.equal((await ended.post('/Sessions/Logout')).status, 204)
    const about = { film: (await api.movie('Red Tide')).Id, show: (await api.show()).Id, none: NOWHERE }, madeUp = 'f'.repeat(32), wrong = [], jellyfin = TARGET === 'jellyfin'
    for (const [call, { who: may, at, body = () => ({}), dry }] of Object.entries(CALLS)) {
      const method = call.split(' ')[0]
      const ask = async (what, a, who, { whose = a.userId ?? admin.userId, key, method: m = method, ...o } = {}) => {
        const other = who !== 'stranger' && whose !== a.userId, c = { ...about, me: whose }, path = at(c)
        if (dry && (jellyfin || verdict(call, who, other, jellyfin) === 'in')) return
        // Jellyfin passes over a `userId` that a call has no use for.
        if (jellyfin && other && !path.includes(whose)) return
        const more = [...(other && !path.includes(whose) ? [`userId=${whose}`] : []), ...(key ? [`ApiKey=${key}`] : [])].join('&')
        const r = await a.call(m, path + (more && (path.includes('?') ? '&' : '?') + more), m === 'POST' ? body() : undefined, o)
        const got = [401, 403].includes(r.status) ? r.status : 'in', want = verdict(call, who, other, jellyfin)
        if (got !== want || (r.status >= 500 && !jellyfin)) wrong.push(`${m} ${call.split(' ')[1]} by ${what}: ${r.status}, not ${want}`)
      }
      await ask('nobody', api.anon(), 'stranger', { anonymous: true })
      if (method === 'GET' && !jellyfin) await ask('nobody', api.anon(), 'stranger', { anonymous: true, method: 'HEAD' })
      await ask('a made-up sign-in', new Api(server.url, 'x', madeUp), 'stranger')
      await ask('a made-up API key', api.anon(), 'stranger', { anonymous: true, key: madeUp })
      await ask('a sign-in that has ended', new Api(server.url, 'caller-ended', ended.token), 'stranger')
      // An empty password is no error to Jellyfin, and DIFF-1181 is about setup.
      if (jellyfin && (may === 'setup' || / users\/.*password$/.test(call))) continue
      if (may === 'user' || may === 'account') {
        await ask('a user about another', user, 'user', { whose: admin.userId })
        await ask('an administrator about another', admin, 'admin', { whose: user.userId })
      }
      await ask('a user', user, 'user')
      await ask('an administrator', admin, 'admin')
    }
    assert.equal((await api.del(`/Users/${made.Id}`)).status, 204)
    assert.deepEqual(wrong, [])
  })
  test('DIFF-1181 an administrator repeating a setup call', async () => {
    assert.equal((await api.get('/Startup/User')).status, differs({ jellyfin: 200, peebee: 401 }))
  })
})

describe('changing the files', TARGET === 'jellyfin' ? 240000 : 120000, ({ test, before }) => {
  before(filled)
  // A scan still running when we add another library can change the names Jellyfin gives the files.
  const endOfScan = async () => {
    if (TARGET === 'jellyfin') await until('the end of the scan', async () => (await api.get('/ScheduledTasks')).json.some(t => t.Key === 'RefreshLibrary' && t.State === 'Idle'))
  }
  const dir = join(tmp, 'extra'), put = (name, from = 'A Green Sea (2005)') => { mkdirSync(join(dir, name), { recursive: true }); copyFileSync(file(from), join(dir, name, `${name}.mp4`)) }
  const has = async n => (await api.movies()).Items.find(i => plain(i.Name) === n && i.RunTimeTicks > 0)
  const extra = once(async () => { put('Extra One (2001)'); assert.equal((await addLibrary(api, 'Extra', 'movies', dir)).status, 204) })
  const extraOne = once(async () => { await extra(); if (!(await has('Extra One'))) await scan(api, 'Extra One', () => has('Extra One')) })
  test('LIB-3 a scan answers at once and finishes later', async () => {
    await extra()
    const t = Date.now(); assert.equal((await api.post('/Library/Refresh')).status, 204); assert.ok(Date.now() - t < 1000)
    await until('Extra One', () => has('Extra One'))
  })
  test('BROWSE-11 BROWSE-12 DIFF-9 names in every script', async () => {
    await extraOne(); const odd = ['Élan Vital (2002)', 'Straße (2003)', '東京 (2006)', '100% Wolf (2004)', 'Film 2 (2001)', 'Film 10 (2001)', 'Eagle (2001)', 'Ezra (2001)', 'Ame\u0301lie (2007)']
    for (const n of odd) put(n); await scan(api, 'the odd names', async () => { const all = await api.movies(); return odd.every(n => all.Items.some(i => i.Name === n && i.RunTimeTicks > 0)) })
    const find = async q => names(await api.movies(`searchTerm=${encodeURIComponent(q)}`))
    for (const [q, name] of [['elan', 'Élan Vital'], ['ÉLAN', 'Élan Vital'], ['strasse', 'Straße'], ['東京', '東京'], ['amelie', 'Ame\u0301lie'], ['amélie', 'Ame\u0301lie'], ['100%', '100% Wolf']]) assert.deepEqual(await find(q), [name], q)
    const order = names(await api.movies()).filter(n => /^(Film|E(?!xtra)|É)/.test(n)); assert.deepEqual(order, ['Eagle', 'Élan Vital', 'Ezra', 'Film 2', 'Film 10'])
    const all = (await api.movies()).TotalRecordCount; assert.equal((await find('%')).length, differs({ jellyfin: all, peebee: 1 }))
    for (const n of odd) rmSync(join(dir, n), { recursive: true }); await scan(api, 'the odd names to go', async () => (await api.movies()).TotalRecordCount === all - odd.length)
  })
  test('DIFF-11 a library name that is taken', async () => {
    const count = async () => (await api.get('/Library/VirtualFolders')).json.length, n = await count()
    assert.equal((await addLibrary(api, 'Movies', 'movies', dir)).status, differs({ jellyfin: 204, peebee: 400 }))
    assert.equal(await count(), differs({ jellyfin: n + 1, peebee: n }))
    if (TARGET === 'jellyfin') assert.equal((await api.del('/Library/VirtualFolders?name=Movies2')).status, 204)
  })
  test('LIB-4 LIB-5 a rescan adds, removes and keeps', async () => {
    await extraOne(); const one = (await has('Extra One')).Id; await api.watched(one); await api.favourite(one)
    put('Extra Two (2002)'); await scan(api, 'Extra Two', () => has('Extra Two'))
    const s = await api.state(one); assert.deepEqual([s.Played, s.IsFavorite], [true, true])
    rmSync(join(dir, 'Extra Two (2002)'), { recursive: true }); await scan(api, 'Extra Two to go', async () => !(await has('Extra Two')))
    assert.equal((await has('Extra One')).Id, one)
  })
  test('LIB-6 a file that is not a video does not stop the scan', async () => {
    await extraOne(); mkdirSync(join(dir, 'Broken (2000)'), { recursive: true }); writeFileSync(join(dir, 'Broken (2000)/Broken (2000).mp4'), 'this is not a video')
    put('Extra Three (2003)'); await scan(api, 'Extra Three', () => has('Extra Three')); assert.ok(server.running)
    const broken = (await api.movies()).Items.find(i => plain(i.Name) === 'Broken'); assert.ok(broken && !broken.RunTimeTicks)
  })
  test('LIB-18 a running time is how long a film plays', async () => {
    await extraOne(); const long = file('Long Drift (2010)'), at = n => { mkdirSync(join(dir, n), { recursive: true }); return join(dir, n, `${n}.mp4`) }, ffmpeg = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a])
    // A cut between two keyframes keeps the pictures from the one before, and an edit list says not to show them.
    ffmpeg('-ss', '10.5', '-i', long, '-t', '6', '-c', 'copy', '-video_track_timescale', '1000', at('Cut Short (2008)'))
    const words = join(tmp, 'late.srt'); writeFileSync(words, '1\n00:00:01,000 --> 00:00:03,000\nHello\n\n2\n00:01:00,000 --> 00:01:05,000\nToo late\n')
    ffmpeg('-i', file('A Green Sea (2005)'), '-i', words, '-map', '0', '-map', '1', '-c', 'copy', '-c:s', 'mov_text', at('Late Words (2009)'))
    await scan(api, 'both films', async () => await has('Cut Short') && await has('Late Words'))
    for (const [name, seconds] of [['Cut Short', 6], ['Late Words', 8]]) { const got = (await has(name)).RunTimeTicks / 1e7; assert.ok(Math.abs(got - seconds) < 0.2, `${name}: ${got}`) }
  })
  test('DIFF-19 a film replaced by a better copy', async () => {
    await extraOne()
    put('Swap (2004)'); await scan(api, 'Swap', () => has('Swap')); const { Id } = await has('Swap'); await api.watched(Id); await api.favourite(Id)
    renameSync(join(dir, 'Swap (2004)/Swap (2004).mp4'), join(dir, 'Swap (2004)/Swap (2004) 4K.mp4'))
    const now = async () => { const m = await has('Swap'); return m && (await api.item(m.Id)).MediaSources[0].Path.endsWith('4K.mp4') && m }
    await scan(api, 'the new copy', now); const m = await now(), s = await api.state(m.Id)
    assert.deepEqual([m.Id === Id, s.Played, s.IsFavorite], differs({ jellyfin: [false, false, false], peebee: [true, true, true] }))
  })
  test('SHOW-6 SHOW-7 DIFF-20 DIFF-1168 episodes named in other ways', async () => {
    const shows = join(tmp, 'other-shows'), clip = file('A Green Sea (2005)'), at = n => join(shows, n), add = n => { mkdirSync(dirname(at(n)), { recursive: true }); copyFileSync(clip, at(n)) }
    const named = ['1x02', 'Kilo - 1x03 - Name', 'Kilo S01.E04', 'S01 E05', 'Episode 6', 'Episode 07 - Name', 'Ep 8', 'E09', '10 - Name', '11', '12. Name', 'Kilo 13', 'season 1 episode 14', 'Kilo S01E15-E16']
    for (const n of named) add(`Kilo/Season 1/${n}.mp4`); add('Kilo/Season 1/Behind the Camera.mp4'); add('Lima/Lima 1x01.mp4'); add('Lima/Lima 02.mp4'); const led = ['01 Name', '02 Name', '10 Name']; for (const n of [...led, '100% Name', ...(TARGET === 'peebee' ? ['30 Mike'] : [])]) add(`30 Mike/Season 1/${n}.mp4`)
    assert.equal((await addLibrary(api, 'Other shows', 'tvshows', shows)).status, 204)
    try {
      const episodes = async name => { const s = (await api.items('recursive=true&includeItemTypes=Series')).Items.find(s => s.Name === name); return s ? (await api.get(`/Shows/${s.Id}/Episodes?userId=${api.userId}`)).json.Items : [] }
      await scan(api, 'the other shows', async () => { const k = await episodes('Kilo'), l = await episodes('Lima'), m = await episodes('30 Mike'); return k.length === named.length + 1 && l.length === 2 && m.length >= 4 && [...k, ...l, ...m].every(e => e.RunTimeTicks > 0) })
      const kilo = await episodes('Kilo'); assert.deepEqual(kilo.filter(e => e.IndexNumber).map(e => [e.ParentIndexNumber, e.IndexNumber, e.Name]), named.map((n, i) => [1, i + 2, n]))
      assert.equal(kilo.filter(e => !e.IndexNumber).length, 1); if (TARGET === 'peebee') assert.ok(!kilo.at(-1).IndexNumber)
      assert.deepEqual((await episodes('Lima')).map(e => e.IndexNumber).sort(), [1, 2])
      assert.deepEqual((await episodes('30 Mike')).filter(e => !/^(100|30)/.test(e.Name)).map(e => [e.IndexNumber, e.Name]), [[1, '01 Name'], [2, '02 Name'], [10, '10 Name']])
      if (TARGET === 'peebee') assert.deepEqual((await episodes('30 Mike')).slice(3).map(e => e.IndexNumber), [undefined, undefined])
      const two = kilo[0].Id; await api.watched(two); await api.favourite(two); renameSync(at('Kilo/Season 1/1x02.mp4'), at('Kilo/Season 1/1x02 better copy.mp4'))
      const now = async () => (await episodes('Kilo')).find(e => e.IndexNumber === 2 && e.RunTimeTicks > 0 && e.Name !== '1x02')
      await scan(api, 'the new copy', now); const e = await now(), s = await api.state(e.Id); if (TARGET === 'peebee') assert.deepEqual([e.Id === two, s.Played, s.IsFavorite], [true, true, true])
    } finally { await api.del('/Library/VirtualFolders?name=Other%20shows&refreshLibrary=true') }
  })
  test('LIB-16 trailers and samples beside films', async () => {
    await extraOne(); const long = 'Red Tide (2019)', films = { 'Trailed (2007)': 'Trailed (2007)-trailer', 'Sampled (2008)': 'a-sample' }
    // Each extra sorts before its film, and the film is the longer one.
    for (const [n, aside] of Object.entries(films)) { put(n, long); copyFileSync(file('A Green Sea (2005)'), join(dir, n, `${aside}.mp4`)) }
    const here = async () => (await api.movies('fields=Path')).Items.filter(i => i.Path.includes('Trailed') || i.Path.includes('Sampled'))
    await scan(api, 'the films with extras', async () => (await has('Trailed')) && (await has('Sampled')))
    assert.deepEqual((await here()).map(i => [plain(i.Name), Math.round(i.RunTimeTicks / 1e7)]), [['Sampled', 20], ['Trailed', 20]])
    for (const n of Object.keys(films)) rmSync(join(dir, n), { recursive: true }); await scan(api, 'them to go', async () => !(await here()).length)
  })
  test('SHOW-9 LIB-16 season folders named in other ways', async () => {
    const shows = join(tmp, 'season-names'), seasons = ['Season1', 'Season 2 (2011)', 'Season 03 - The Deep', 'Series 4']
    const add = (folder, name) => { mkdirSync(join(shows, 'Mike', folder), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(shows, 'Mike', folder, `${name}.mp4`)) }
    seasons.forEach((f, i) => add(f, `Mike S0${i + 1}E01`)); add('Season1', 'Mike S01E01-trailer')
    assert.equal((await addLibrary(api, 'Season names', 'tvshows', shows)).status, 204)
    try {
      const episodes = async () => { const s = (await api.items('recursive=true&includeItemTypes=Series')).Items.find(s => s.Name === 'Mike'); return s ? (await api.get(`/Shows/${s.Id}/Episodes?userId=${api.userId}`)).json.Items : [] }
      await scan(api, 'the seasons', async () => { const e = await episodes(); return e.some(e => e.ParentIndexNumber === 4) && e.every(e => e.RunTimeTicks > 0) })
      assert.deepEqual((await episodes()).map(e => [e.ParentIndexNumber, e.IndexNumber, e.Name]), [1, 2, 3, 4].map(n => [n, 1, `Mike S0${n}E01`]))
    } finally { await api.del('/Library/VirtualFolders?name=Season%20names&refreshLibrary=true') }
  })
  test('SHOW-9 SHOW-11 SHOW-12 SHOW-13 SHOW-14 SHOW-15 SHOW-16 DIFF-1160 DIFF-1163 DIFF-1164 DIFF-1166 DIFF-5081 shows kept in other ways', async () => {
    const shows = join(tmp, 'kept-shows'), clip = file('A Green Sea (2005)'), bare = differs({ jellyfin: undefined, peebee: 1 }), want = {
      Oscar: { '5/Oscar S05E01': [5, 1], '6th Season/Oscar S06E01': [6, 1], 'Oscar.S07.1080p.WEB/oscar.s07e01.web': [7, 1], 'Staffel 8/Oscar S08E01': [8, 1], 'Säsong 9/Oscar S09E01': [9, 1] },
      Papa: { 'Season 1/Papa S01E01/abc': [1, 1], 'Season 1/Disc 1/Papa S01E02': [1, 2], 'Papa S01E03/Papa S01E03': [1, 3], 'Extras/Papa S01E04': null },
      Sierra: { 'Sierra.Part.1': [bare, 1], 'Sierra.Part.2': differs({ jellyfin: null, peebee: [1, 2] }) },
      Romeo: { '[Grp] Romeo - 05 [1080p][ABCD1234]': [differs({ jellyfin: undefined, peebee: 1 }), 5], 'Season 1/[Grp]_Romeo_-_06_(720p)': [1, 6], 'Season 1/[Grp] Romeo - 07v2': [1, 7] },
      Tango: { 'Tango Season 2/03': [2, 3], 'Tango Season 2/Tango S01E05': [differs({ jellyfin: 1, peebee: 2 }), 5] },
      Uniform: { '2024/Uniform.2024.03.05': [2024, undefined, undefined, 2024], '2024/Uniform - 2024-03-06 - Guest': [2024, undefined, undefined, 2024], '2023/Uniform S2023E01': [2023, 1] },
      Victor: { 'Victor.2024.03.05': [bare, undefined, undefined, 2024], '06.03.2024': [bare, undefined, undefined, 2024] },
      Whiskey: { 'Whiskey 1of3': [bare, 1], 'Whiskey 2of3': [bare, 2] }, Xray: { 'Xray Part 1 - Dawn': [bare, 1], 'Xray Part 2 - Dusk': [bare, 2] }, Yankee: { 'Yankee Part One': [bare], 'Yankee Part Two': [bare], 'Yankee à l’été 海': [bare] },
      'Zulu [tvdbid-1]': { 'Season 1/Zulu 16': [1, 16], 'Season 1/Zulu - 17': [1, 17], 'Season 1/Another - 18': [1, 18], 'Season 1/Another - 19 - Name': [1, 19] },
      'The [REC] Files': { 'Season 1/The [REC] Files 16': [differs({ jellyfin: undefined, peebee: 1 }), differs({ jellyfin: undefined, peebee: 16 })] },
      'Hotel.Bravo.S01.720p.WEB': { 'Hotel.Bravo.S01E01.720p': [1, 1] }, 'Hotel Charlie Season 1': { 'Hotel Charlie S01E01': [1, 1] }, 'Hotel.D.E.L.T.A': { 'Season 1/D S01E01': [1, 1] },
      Quebec: { 'Season 1/Quebec S01E01-E02': [1, 1, 2], 'Season 1/Quebec S01E03E04': [1, 3, 4], 'Season 1/Quebec 1x05-06': [1, 5, 6], 'Season 1/Quebec S01E07-S01E08': [1, 7, differs({ jellyfin: undefined, peebee: 8 })], 'Season 1/Quebec S01E09-x264': [1, 9, differs({ jellyfin: 264, peebee: undefined })], 'Season 1/Quebec S01E10-1080p': [1, 10] },
    }, flat = Object.entries(want).flatMap(([s, all]) => Object.entries(all).map(([f, n]) => [`${s}/${f}.mp4`, n])), listed = flat.filter(([, n]) => n)
    for (const [f] of flat) { mkdirSync(dirname(join(shows, f)), { recursive: true }); copyFileSync(clip, join(shows, f)) }
    if (TARGET === 'peebee') symlinkSync(join(shows, 'Papa'), join(shows, 'Papa/Season 1/again'))
    assert.equal((await addLibrary(api, 'Kept shows', 'tvshows', shows)).status, 204)
    try {
      const here = async () => (await api.items('recursive=true&includeItemTypes=Episode&fields=Path')).Items.filter(e => e.Path.startsWith(shows))
      await scan(api, 'the kept shows', async () => { const e = await here(); return e.length >= listed.length && e.every(e => e.RunTimeTicks > 0) })
      const plain = l => l.sort(([a], [b]) => a < b ? -1 : 1); assert.deepEqual(plain((await here()).map(e => [e.Path.slice(shows.length + 1), [e.ParentIndexNumber, e.IndexNumber, e.IndexNumberEnd, e.ProductionYear]])), plain(listed.map(([f, n]) => [f, [n[0], n[1], n[2], n[3]]])))
      const called = (await api.items('recursive=true&includeItemTypes=Series&fields=Path')).Items.filter(s => s.Path.startsWith(shows)).map(s => s.Name); for (const n of ['Hotel Bravo', 'Hotel Charlie', 'Hotel D.E.L.T.A']) assert.ok(called.includes(n), `${n} in ${called}`)
    } finally { await api.del('/Library/VirtualFolders?name=Kept%20shows&refreshLibrary=true') }
  })
  test('SHOW-18 a show on two drives', async () => {
    const root = join(tmp, 'drives'), clip = file('A Green Sea (2005)'), put = f => { mkdirSync(dirname(join(root, f)), { recursive: true }); copyFileSync(clip, join(root, `${f}.mp4`)) }, inside = d => i => i.Path.startsWith(join(root, d))
    for (const f of ['a/Newt (2010)/Season 1/Newt S01E01', 'a/Newt (2010)/Season 1/Newt S01E02', 'b/Newt (2010)/Season 1/Newt S01E03', 'b/Newt (2010)/Season 2/Newt S02E01', 'a/Toad (1999)/Season 1/Toad S01E01', 'b/toad/Season 1/Toad S01E02', 'b/Only Here/Season 1/Only Here S01E01', 'a/Zander/Season 1/Zander S01E01']) put(f)
    assert.equal((await addLibrary(api, 'Drives', 'tvshows', join(root, 'a'))).status, 204); assert.equal((await api.post('/Library/VirtualFolders/Paths?refreshLibrary=false', { Name: 'Drives', PathInfo: { Path: join(root, 'b') } })).status, 204)
    const shows = async () => (await api.items('recursive=true&includeItemTypes=Series&fields=Path&sortBy=SortName')).Items.filter(inside('')), eps = async s => (await api.get(`/Shows/${s.Id}/Episodes?userId=${api.userId}&fields=Path`)).json.Items
    const here = async () => { const out = []; for (const s of await shows()) out.push(`${s.Name.toLowerCase()} ${(await eps(s)).map(e => `${e.ParentIndexNumber}x${e.IndexNumber}`)}`); return out.join('; ') }, is = async (what, want) => { let now; try { await scan(api, what, async () => (now = await here()) === want) } catch { assert.equal(now, want) } }
    const all = 'newt 1x1,1x2,1x3,2x1; only here 1x1; toad 1x1,1x2; zander 1x1'
    try {
      await is('the shows', all); const newt = (await shows())[0], third = (await eps(newt))[2]
      await api.watched(third.Id); await api.favourite(newt.Id); assert.deepEqual((await api.get(`/Shows/NextUp?userId=${api.userId}&seriesId=${newt.Id}`)).json.Items.map(e => [e.ParentIndexNumber, e.IndexNumber]), [[2, 1]])
      put('b/Newt (2010)/Season 2/Newt S02E02'); await is('one more', all.replace('2x1', '2x1,2x2'))
      if (TARGET !== 'peebee') return
      const same = async () => { const [s] = await shows(), e = (await eps(s))[2]; assert.deepEqual([s.Id, s.UserData.IsFavorite, e.Id, e.UserData.Played], [newt.Id, true, third.Id, true]) }
      assert.equal((await api.item(newt.Id)).CanDelete, false)
      // Each of the drives goes, and leaves an empty folder where it was. Then something new comes on the other one.
      for (const [away, other] of [['b', 'a'], ['a', 'b']]) {
        renameSync(join(root, away), join(root, 'away')); mkdirSync(join(root, away)); put(`${other}/Newt (2010)/Season 3/Newt S03E0${away === 'b' ? 1 : 2}`)
        await is(`the show without ${away}`, all.replace('2x1', away === 'b' ? '2x1,2x2,3x1' : '2x1,2x2,3x1,3x2')); await same()
        rmSync(join(root, away), { recursive: true }); renameSync(join(root, 'away'), join(root, away)); await is(`${away} again`, all.replace('2x1', away === 'b' ? '2x1,2x2,3x1' : '2x1,2x2,3x1,3x2')); await same()
      }
      // Its episodes on both drives go, one drive after the other, and only those folders are looked at.
      const only = async d => { rmSync(join(root, d), { recursive: true }); assert.equal((await api.post('/Library/Media/Updated', { Updates: [{ Path: join(root, d), UpdateType: 'Deleted' }] })).status, 204) }
      // The first folder goes in two steps, as when somebody deletes it: what is in it, and then the folder.
      await only('a/Toad (1999)/Season 1'); await until('half of the toad', async () => /toad 1x2;/.test(await here()), 5000); await only('a/Toad (1999)'); await sleep(300); assert.match(await here(), /toad 1x2;/) // sleep: long enough for a scan
      await only('b/toad'); await until('no toad', async () => !/toad/.test(await here()), 5000)
      // For good, one is a show of its own again.
      rmSync(join(root, 'a/Newt (2010)'), { recursive: true }); await is('half of it', 'newt 1x3,2x1,2x2,3x2; only here 1x1; zander 1x1'); const [s] = await shows(); assert.deepEqual([s.UserData.IsFavorite, (await eps(s))[0].UserData.Played], [true, true])
      // The other drive has two folders of that name, which differ in capitals. The show goes on in the one where its episodes are, and the other is its own.
      const zebus = async () => (await shows()).filter(s => /zebu/i.test(s.Name)), paths = async () => (await zebus()).map(s => s.Path.slice(root.length + 1)).sort(), zebu = async (what, want) => { let now; try { await scan(api, what, async () => isDeepStrictEqual(now = await paths(), want)) } catch { assert.deepEqual(now, want) } }
      put('a/zebu/Season 1/zebu S01E01'); put('b/zebu/Season 1/zebu S01E02'); await zebu('the zebu', ['a/zebu']); const [z] = await zebus(); await api.favourite(z.Id)
      mkdirSync(join(root, 'b/Zebu')); rmSync(join(root, 'a/zebu'), { recursive: true }); await zebu('the zebu on one drive', ['b/zebu']); assert.deepEqual((await zebus()).map(s => [s.Name, s.Id, s.UserData.IsFavorite]), [['zebu', z.Id, true]])
      put('b/Zebu/Season 1/Zebu S01E03'); await zebu('two of them', ['b/Zebu', 'b/zebu']); assert.deepEqual((await zebus()).map(s => [s.Name, s.UserData.IsFavorite]).sort(), [['Zebu', false], ['zebu', true]])
    } finally { await api.del('/Library/VirtualFolders?name=Drives&refreshLibrary=true') }
  })
  test('SHOW-17 DIFF-1167 a show with a folder for each season', async () => {
    const root = join(tmp, 'season-folders'), clip = file('A Green Sea (2005)'), put = f => { mkdirSync(dirname(join(root, f)), { recursive: true }); copyFileSync(clip, join(root, `${f}.mp4`)) }
    for (const f of ['Lynx.S02.720p/Lynx.S02E01', 'Lynx.S01.720p/Lynx.S01E01', 'Lynx.S01.720p/Lynx.S01E02', 'Otter/Season 1/Otter S01E01', 'Otter Season 2/Otter S02E02', 'Remade (1980)/Season 1/Remade S01E01', 'Remade (2010)/Season 1/Remade S01E02']) put(f)
    assert.equal((await addLibrary(api, 'Season folders', 'tvshows', root)).status, 204)
    try {
      const here = async () => { const out = {}, l = (await api.items('recursive=true&includeItemTypes=Series&fields=Path&sortBy=SortName')).Items.filter(s => s.Path.startsWith(root)); for (const s of l) { const of = async what => (await api.get(`/Shows/${s.Id}/${what}?userId=${api.userId}`)).json.Items; (out[s.Name] ??= []).push([(await of('Seasons')).map(x => x.IndexNumber), (await of('Episodes')).map(e => [e.ParentIndexNumber, e.IndexNumber])]) } return out }
      const is = async (what, want) => { let now; try { await scan(api, what, async () => isDeepStrictEqual(now = await here(), want)) } catch { assert.deepEqual(now, want) } }
      const rest = { Otter: [[[1, 2], [[1, 1], [2, 2]]]], Remade: differs({ jellyfin: [[[1], [[1, 1], [1, 2]]]], peebee: [[[1], [[1, 1]]], [[1], [[1, 2]]]] }) }
      await is('the shows', { Lynx: [[[1, 2], [[1, 1], [1, 2], [2, 1]]]], ...rest })
      const lynx = async () => (await api.items('recursive=true&includeItemTypes=Series')).Items.find(s => s.Name === 'Lynx'), seen = (await api.get(`/Shows/${(await lynx()).Id}/Episodes?userId=${api.userId}`)).json.Items[0]; await api.watched(seen.Id)
      if (TARGET === 'peebee') { const s = await api.item((await lynx()).Id); assert.equal(s.CanDelete, false); assert.equal((await api.del(`/Items/${s.Id}`)).status, 401) }
      put('Lynx.S03.720p/Lynx.S03E01'); await is('another season', { Lynx: [[[1, 2, 3], [[1, 1], [1, 2], [2, 1], [3, 1]]]], ...rest }); assert.equal((await api.state(seen.Id)).Played, true)
      const last = (await api.get(`/Shows/${(await lynx()).Id}/Episodes?userId=${api.userId}`)).json.Items.at(-1); await api.watched(last.Id)
      rmSync(join(root, 'Lynx.S02.720p'), { recursive: true }); await is('one season to go', { Lynx: [[[1, 3], [[1, 1], [1, 2], [3, 1]]]], ...rest })
      rmSync(join(root, 'Lynx.S01.720p'), { recursive: true }); await is('the first season to go', { Lynx: [[[3], [[3, 1]]]], ...rest }); assert.equal((await api.state(last.Id)).Played, true)
      // Another folder of the show gives its episodes other IDs. What people did goes along, and so do lists.
      const third = async () => (await api.items('recursive=true&includeItemTypes=Episode&fields=Path')).Items.find(i => i.Path === join(root, 'Lynx.S03.720p/Lynx.S03E01.mp4')), list = (await api.post('/Playlists', { Name: 'Cats', Ids: [last.Id], UserId: api.userId })).json.Id, stays = async () => { const e = await third(); assert.deepEqual([e.UserData.Played, (await api.get(`/Playlists/${list}/Items?userId=${api.userId}`)).json.Items.map(i => i.Id)], [true, [e.Id]]) }
      put('Lynx (2010)/Season 4/Lynx S04E01'); await is('its folder with a year', { Lynx: [[[3, 4], [[3, 1], [4, 1]]]], ...rest }); await stays()
      if (TARGET === 'peebee') { put('Lynx/Season 5/Lynx S05E01'); await is('a second one', { Lynx: [[[3, 5], [[3, 1], [5, 1]]], [[4], [[4, 1]]]], ...rest }); await stays(); for (const n of ['Lynx', 'Lynx (2010)']) rmSync(join(root, n), { recursive: true }); await is('both to go', { Lynx: [[[3], [[3, 1]]]], ...rest }); await stays() }
      await api.del(`/Items/${list}`)
    } finally { await api.del('/Library/VirtualFolders?name=Season%20folders&refreshLibrary=true') }
  })
  test('LIB-15 IMG-4 a rescan sees what changed, and only that', async () => {
    await extraOne(); const n = 'Repainted (2009)', film = join(dir, n, `${n}.mp4`), poster = join(dir, n, 'poster.jpg'), red = `${MEDIA}/movies/Red Tide (2019)/poster.jpg`
    const day = new Date('2020-01-02T03:04:05Z')
    put(n); utimesSync(film, day, day); copyFileSync(red, poster); await scan(api, n, async () => (await has('Repainted'))?.ImageTags.Primary); const was = await has('Repainted')
    // Broken, but with its size and date as they were: a scan that read it would lose its length.
    writeFileSync(film, Buffer.alloc(statSync(film).size)); utimesSync(film, day, day)
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', red, '-vf', 'negate', poster]); utimesSync(poster, new Date(), new Date(Date.now() + 5000))
    await scan(api, 'the new picture', async () => { const m = await has('Repainted'); return m && m.ImageTags.Primary !== was.ImageTags.Primary })
    assert.equal((await has('Repainted')).RunTimeTicks, was.RunTimeTicks)
    assert.ok((await api.get(`/Items/${was.Id}/Images/Primary`)).buf.equals(readFileSync(poster)))
    copyFileSync(file('Red Tide (2019)'), film); await scan(api, 'the longer copy', async () => (await has('Repainted'))?.RunTimeTicks > was.RunTimeTicks)
    rmSync(join(dir, n), { recursive: true }); await scan(api, 'it to go', async () => !(await has('Repainted')))
  })
  test('SYS-5 everything survives a restart', async () => {
    await extraOne(); const usual = (await api.get('/System/Configuration')).json; await api.post('/System/Configuration', { ...usual, ServerName: 'Reef', MaxResumePct: 80 })
    await api.post('/Auth/Keys?app=kept')
    await api.post('/ScheduledTasks/7738148ffcd07979c7ceb148e06b3aed/Triggers', [{ Type: 'DailyTrigger', TimeOfDayTicks: 0 }])
    const look = async () => { const m = await has('Extra One'), kept = (await api.get('/System/Configuration')).json; return { server: (await api.get('/System/Info/Public')).json.Id, name: [kept.ServerName, kept.MaxResumePct], keys: (await api.get('/Auth/Keys')).json.Items.map(i => [i.AppName, i.AccessToken]), task: await until('the scan', async () => { const t = (await api.get('/ScheduledTasks/7738148ffcd07979c7ceb148e06b3aed')).json; return t.State === 'Idle' && [t.Triggers, t.LastExecutionResult.Status] }), films: names(await api.movies()), id: m.Id, state: await api.state(m.Id), libs: (await api.get('/Library/VirtualFolders')).json.map(l => l.Name).sort() } }
    const earlier = await look(); assert.deepEqual(earlier.name, ['Reef', 80]); assert.equal(earlier.keys.length, 1); await server.restart(); assert.deepEqual(await look(), earlier); await api.post('/System/Configuration', usual)
  })
  test('LIB-9 DIFF-18 a drive that is not there', async () => {
    const drive = join(tmp, 'drive'), other = join(tmp, 'other'), lib = join(tmp, 'linking'), film = 'Far Shore (2008)', linked = 'Near Shore (2009)'
    for (const [d, n] of [[drive, film], [other, linked]]) { mkdirSync(join(d, n), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(d, n, `${n}.mp4`)) }
    mkdirSync(lib); symlinkSync(join(other, linked), join(lib, linked)); mkdirSync(join(lib, 'Shore Leave (2010)')); copyFileSync(file('A Green Sea (2005)'), join(lib, 'Shore Leave (2010)/Shore Leave (2010).mp4'))
    for (const [n, d] of [['Drive', drive], ['Linking', lib]]) assert.equal((await addLibrary(api, n, 'movies', d)).status, 204)
    const all = ['Far Shore', 'Near Shore', 'Shore Leave'], here = async () => names(await api.movies()).filter(n => all.includes(n))
    await scan(api, 'the shores', async () => (await here()).length === 3)
    // Each scan also finds a new film, which shows that it has finished.
    let n = 0
    const rescan = async () => { const name = `Marker ${++n} (2001)`; put(name); await scan(api, name, () => has(`Marker ${n}`)); await sleep(TARGET === 'jellyfin' ? 3000 : 0) }
    renameSync(drive, `${drive}-away`); await rescan(); assert.deepEqual(await here(), all, 'the folder is missing')
    mkdirSync(drive); await rescan(); assert.deepEqual(await here(), all, 'the folder is empty')
    renameSync(other, `${other}-away`); await rescan(); assert.deepEqual(await here(), differs({ jellyfin: ['Far Shore', 'Shore Leave'], peebee: all }), 'the link leads nowhere')
    // A film that is really gone still goes.
    rmSync(join(lib, linked)); await rescan(); assert.deepEqual(await here(), ['Far Shore', 'Shore Leave'])
    for (const l of ['Drive', 'Linking']) assert.equal((await api.del(`/Library/VirtualFolders?name=${l}&refreshLibrary=true`)).status, 204)
    await until('the shores to go', async () => (await here()).length === 0)
    for (let i = 1; i <= n; i++) rmSync(join(dir, `Marker ${i} (2001)`), { recursive: true })
    await scan(api, 'the markers to go', async () => !(await has('Marker 1')))
  })
  test('LIB-10 films in folders within folders', async () => {
    await extraOne(); const deep = [['Box Set (1999)', 'Deep One (2004)'], ['Letters', 'D', 'Deep Two (2005)']]
    for (const p of deep) { const d = join(dir, ...p); mkdirSync(d, { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(d, `${p.at(-1)}.mp4`)) }
    // It is found by the same scan, so there is no need to wait long for the others.
    put('Extra Four (2004)'); await scan(api, 'Extra Four', () => has('Extra Four')); await sleep(TARGET === 'jellyfin' ? 3000 : 0)
    assert.deepEqual(names(await api.movies()).filter(n => /^(Deep (One|Two)|Box|Letters|D$)/.test(n)), ['Deep One', 'Deep Two'])
  })
  test('LIB-11 DIFF-23 films together in one folder', async () => {
    await extraOne(); const all = ['Loose/A/Alpha (1981).mp4', 'Loose/A/Atlas (1982).mp4', 'Loose/B/Beta (1983).mp4', 'Loose/Mixed/Gamma (1984).mp4', 'Loose/Mixed/Delta (1985)/x.mp4', 'Loose/Extras/bonus.mp4',
      'Omega (1986)/Omega (1986) - 1080p.mp4', 'Omega (1986)/Omega (1986) - 720p.mp4', 'Sigma (1987)/Sigma (1987) cd1.mp4', 'Sigma (1987)/Sigma (1987) cd2.mp4', 'Kappa (1988)/Extras/bonus.mp4']
    for (const f of all) { mkdirSync(join(dir, f, '..'), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(dir, f)) }
    put('Extra Five (2006)'); await scan(api, 'Extra Five', () => has('Extra Five')); await sleep(TARGET === 'jellyfin' ? 3000 : 0)
    const found = (await api.movies()).Items.filter(i => (i.ProductionYear >= 1981 && i.ProductionYear <= 1988) || /^(B|bonus|Loose|Extras|Kappa|x)\b/.test(i.Name)).map(i => `${plain(i.Name)} ${i.ProductionYear}`)
    assert.deepEqual(found, ['Alpha 1981', 'Atlas 1982', differs({ jellyfin: 'B 1983', peebee: 'Beta 1983' }), 'Delta 1985', 'Gamma 1984', 'Omega 1986', 'Sigma 1987'])
    for (const d of ['Loose', 'Omega (1986)', 'Sigma (1987)', 'Kappa (1988)', 'Extra Five (2006)']) rmSync(join(dir, d), { recursive: true })
    await scan(api, 'them to go', async () => !(await has('Extra Five')))
  })
  test('LIB-28 LIB-29 DIFF-1161 DIFF-1162 years in names, and films together without them', async () => {
    const films = join(tmp, 'odd-films'), clip = file('A Green Sea (2005)'), dated = { 'Nori.2021.1080p.WEB': 2021, 'Ulva [1954]': 1954, 'Dulse (2012) [1080p]': 2012, 'Wrack.1984.1999.DVDRip': 1999, 1917: undefined, 'Laver 1920x1080': differs({ jellyfin: 1920, peebee: undefined }) }
    const together = ['Shore/one', 'Shore/two', 'Shore/two-trailer', 'Coast/Coast', 'Coast/other', 'Cliff/x cd1', 'Cliff/x cd2', 'Dune (2001)/Dune (2001)', 'Dune (2001)/making of']
    for (const f of [...Object.keys(dated).map(n => `${n}/${n}`), ...together]) { mkdirSync(dirname(join(films, f)), { recursive: true }); copyFileSync(clip, join(films, `${f}.mp4`)) }
    assert.equal((await addLibrary(api, 'Odd films', 'movies', films)).status, 204)
    try {
      const want = [...Object.entries(dated), ['Cliff', undefined], ['Coast', undefined], ['Dune', 2001], ['one', undefined], ['other', undefined], ['two', undefined], ...differs({ jellyfin: [['making of', undefined]], peebee: [] })]
      const here = async () => (await api.movies('fields=Path')).Items.filter(i => i.Path.startsWith(films)), order = l => l.map(([n, y]) => `${n} ${y}`).sort()
      await scan(api, 'the odd films', async () => { const l = await here(); return l.length >= want.length && l.every(i => i.RunTimeTicks > 0) })
      assert.deepEqual(order((await here()).map(i => [plain(i.Name), i.ProductionYear])), order(want))
    } finally { await api.del('/Library/VirtualFolders?name=Odd%20films&refreshLibrary=true') }
  })
  test('LIB-30 DIFF-1165 films inside and beside the folders of others', async () => {
    await endOfScan()
    const films = join(tmp, 'nested-films'), clip = file('A Green Sea (2005)')
    const want = { 'Tern (2003)/Tern (2003)': 'Tern (2003) 2003', 'Tern (2003)/Tern 2 (2009)/Tern 2 (2009)': 'Tern 2 (2009) 2009', 'Tern (2003)/Bonus Disc/Interview': differs({ jellyfin: 'Bonus Disc undefined', peebee: undefined }),
      'Tern (2003)/Tern.2003.720p/Tern.2003.720p': differs({ jellyfin: 'Tern.2003.720p 2003', peebee: undefined }), 'Skua/Skua': 'Skua undefined', 'Skua/Dunlin/Dunlin': 'Dunlin undefined', 'Skua/Sample/skua-sample': undefined,
      'Waders/Godwit': 'Godwit undefined', 'Waders/Knot/Knot': 'Knot undefined', 'Box (1990)/Ruff (1991)': 'Ruff 1991', 'Box (1990)/Avocet (1992)/Avocet (1992)': 'Avocet (1992) 1992', 'Grey.Plover.2011.1080p.WEB': 'Grey.Plover 2011' }
    for (const f of Object.keys(want)) { mkdirSync(dirname(join(films, f)), { recursive: true }); copyFileSync(clip, join(films, `${f}.mp4`)) }
    assert.equal((await addLibrary(api, 'Nested films', 'movies', films)).status, 204)
    try {
      const here = async () => (await api.movies('fields=Path')).Items.filter(i => i.Path.startsWith(films)), all = Object.entries(want).filter(([, n]) => n).map(([f, n]) => `${f}: ${n}`).sort()
      await scan(api, 'the nested films', async () => { const l = await here(); return l.length >= all.length && l.every(i => i.RunTimeTicks > 0) })
      assert.deepEqual((await here()).map(i => `${i.Path.slice(films.length + 1, -4)}: ${i.Name} ${i.ProductionYear}`).sort(), all)
    } finally { await api.del('/Library/VirtualFolders?name=Nested%20films&refreshLibrary=true') }
  })
  test('LIB-5080 DIFF-5080 episodes that lie loose in a folder of shows', async () => {
    await endOfScan()
    const root = join(tmp, 'loose-shows'), put = f => { mkdirSync(dirname(join(root, f)), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(root, `${f}.mp4`)) }
    const loose = ['Dabchick 2x05 - Dawn', 'Dabchick S02E04', 'Just a name', 'S03E07'], twins = ['Smew S01E01', 'Teal S01E01']
    for (const f of ['Eider/Season 1/Eider S01E01', ...loose, 'Dabchick S02E04-sample', 'trailer', ...twins]) put(f); writeFileSync(join(root, 'Dabchick S02E04.en.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello\n')
    assert.equal((await addLibrary(api, 'Loose shows', 'tvshows', root)).status, 204)
    try {
      const at = (await api.get('/Library/VirtualFolders')).json.find(l => l.Name === 'Loose shows').ItemId, list = async (p, more = '') => { const r = (await api.get(`${p}parentId=${at}${more}`)).json; return r.Items ?? r }, all = () => list('/Items?', '&recursive=true&includeItemTypes=Episode&fields=Path'), sorted = l => l.map(i => i.Name).sort()
      const want = ['Eider S01E01', ...loose, ...differs({ jellyfin: ['Smew S01E01'], peebee: twins })].sort(); await scan(api, 'the loose ones', async () => { const l = await all(); return l.length >= want.length && l.every(i => i.RunTimeTicks > 0) })
      assert.deepEqual(sorted(await all()).map(n => TARGET === 'jellyfin' && n === 'Teal S01E01' ? 'Smew S01E01' : n), want)
      const one = (await all()).find(i => i.Name === 'Dabchick S02E04'), { json } = await api.get(`/Items/${one.Id}`), none = (await all()).find(i => i.Name === 'Just a name')
      assert.deepEqual([one, json].map(i => [i.Type, i.ParentIndexNumber, i.IndexNumber, i.SeriesId ?? null, i.SeriesName, i.SeasonId ?? null, i.SeasonName, i.HasSubtitles]), Array(2).fill(['Episode', 2, 4, null, undefined, null, 'Season Unknown', true])); assert.deepEqual([none.ParentIndexNumber, none.IndexNumber], [undefined, undefined])
      // Beside the shows in their library, and those with a number come first, in its order.
      const beside = (await list('/Items?', '&sortBy=SortName')).filter(i => !/^(Smew|Teal)/.test(i.Name)); assert.deepEqual(beside.map(i => `${i.Type} ${i.Name}`), ['Episode Dabchick S02E04', 'Episode Dabchick 2x05 - Dawn', 'Episode S03E07', 'Series Eider', 'Episode Just a name'])
      assert.deepEqual(sorted((await api.get('/Items?recursive=true&searchTerm=dabchick')).json.Items), ['Dabchick 2x05 - Dawn', 'Dabchick S02E04']); assert.equal((await api.get(`/Items/${one.Id}/PlaybackInfo`)).json.MediaSources.length, 1)
      await api.watched(one.Id); assert.equal((await api.state(one.Id)).Played, true)
      for (const p of ['/Items/Latest?', '/Shows/NextUp?']) assert.deepEqual((await list(p)).filter(i => !/^Eider/.test(i.Name)), [], p)
      // One that goes takes nothing else with it.
      rmSync(join(root, 'S03E07.mp4')); await scan(api, 'it to go', async () => !(await all()).some(i => i.Name === 'S03E07')); assert.equal((await api.state(one.Id)).Played, true)
    } finally { await api.del('/Library/VirtualFolders?name=Loose%20shows&refreshLibrary=true') }
  })
  test('LIB-1241 DIFF-6460 films with rarer endings', async () => {
    const root = join(tmp, 'endings'), ends = ['MTS', 'm2t', '3gp', 'vob', 'divx', 'ogm', 'rmvb', 'wtv', 'dvr-ms', 'mk3d']
    for (const e of [...ends, 'txt']) { mkdirSync(join(root, `Ends ${e} (2001)`), { recursive: true }); copyFileSync(join(MEDIA, 'movies/Red Tide (2019)/Red Tide (2019).mp4'), join(root, `Ends ${e} (2001)`, `Ends ${e} (2001).${e}`)) }
    mkdirSync(join(root, 'Ends dv (2001)')); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=720x576:r=25:d=3', '-f', 'lavfi', '-i', 'color=blue:s=720x576:r=25:d=3', '-f', 'lavfi', '-i', 'sine=d=6', '-filter_complex', '[0][1]concat[v]', '-map', '[v]', '-map', '2', '-target', 'pal-dv', join(root, 'Ends dv (2001)/Ends dv (2001).dv')])
    mkdirSync(join(root, 'Whole tape (2001)')); execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=960x720:r=50:d=1', '-pix_fmt', 'yuv422p', '-c:v', 'dvvideo', join(root, 'Whole tape (2001)/Whole tape (2001).dv')])
    assert.equal((await addLibrary(api, 'Endings', 'movies', root)).status, 204)
    try {
      const here = async () => (await api.movies('fields=Path')).Items.filter(i => i.Path.startsWith(root))
      await scan(api, 'the films', async () => { const l = await here(); return l.length > ends.length + 1 && l.every(i => i.RunTimeTicks > 0) })
      assert.deepEqual((await here()).map(i => i.Path.split('.').at(-1)).sort(), [...ends, 'dv', 'dv'].toSorted())
      // A tape is really played, from its start and from a later place.
      const tapes = (await here()).filter(i => i.Path.endsWith('.dv')), tape = tapes.find(i => /Ends dv/.test(i.Path)), p = await open(api, (await pick(api, tape.Id)).TranscodingUrl), f = join(tmp, 'tape.ts')
      for (const [i, laced] of [[tape, differs({ jellyfin: false, peebee: true })], [tapes.find(i => i !== tape), false]]) {
        const [video] = (await api.items(`ids=${i.Id}&fields=MediaStreams`)).Items[0].MediaStreams.filter(s => s.Type === 'Video'); assert.deepEqual([video.Codec, video.IsInterlaced], ['dvvideo', laced], i.Name)
      }
      assert.ok(Math.abs(tape.RunTimeTicks / 1e7 - 6) < 0.1); for (const [n, want] of [[0, 'red'], [p.segments.length - 1, 'blue']]) {
        writeFileSync(f, await segment(api, p.segments[n])); const [r, , b] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']); assert.equal(r > b ? 'red' : 'blue', want, `piece ${n}`)
      }
    } finally { await api.del('/Library/VirtualFolders?name=Endings') }
  })
  test('LIB-31 DIFF-5170 whole discs', async () => {
    const root = join(tmp, 'discs'), dvd = (name, ...clips) => clips.forEach(([colour, seconds], n) => {
      mkdirSync(join(root, name), { recursive: true }); const f = join(root, name, `VTS_0${n + 1}_1.VOB`)
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${colour}:s=720x576:r=25:d=${seconds / 2}`, '-f', 'lavfi', '-i', `color=blue:s=720x576:r=25:d=${seconds / 2}`, '-f', 'lavfi', '-i', `sine=d=${seconds}`, '-filter_complex', '[0][1]concat[v]', '-map', '[v]', '-map', '2', '-target', 'pal-dvd', '-f', 'vob', f])
      // A real one is cut after 1 GB, wherever that is.
      const all = readFileSync(f), at = Math.floor(all.length / 4096) * 2048; if (n) { writeFileSync(f, all.subarray(0, at)); writeFileSync(f.replace('_1.', '_2.'), all.subarray(at)) }
    })
    dvd("Dvd's (2000)/VIDEO_TS", ['green', 4], ['red', 20]); dvd('Flat Dvd (2001)', ['green', 4], ['red', 20]); for (const d of ["Dvd's (2000)/VIDEO_TS", 'Flat Dvd (2001)']) writeFileSync(join(root, d, 'VIDEO_TS.IFO'), '')
    if (TARGET === 'peebee') { mkdirSync(join(root, 'Ray (2002)/BDMV/STREAM'), { recursive: true }); for (const [n, d] of [[1, 2], [2, 12]]) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=320x180:r=24:d=${d}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-f', 'mpegts', '-mpegts_m2ts_mode', '1', join(root, `Ray (2002)/BDMV/STREAM/0000${n}.m2ts`)]) }
    assert.equal((await addLibrary(api, 'Discs', 'movies', root)).status, 204)
    try {
      const here = async () => (await api.movies('fields=Path&sortBy=SortName')).Items.filter(i => i.Path.startsWith(root)), want = differs({ jellyfin: 2, peebee: 3 })
      await scan(api, 'the discs', async () => { const l = await here(); return l.length >= want && l.every(i => i.RunTimeTicks > 0) }); const l = await here(), long = differs({ jellyfin: 14, peebee: 20 })
      assert.deepEqual(l.map(i => [plain(i.Name), i.ProductionYear, Math.round(i.RunTimeTicks / 1e7)]), [["Dvd's", 2000, long], ['Flat Dvd', 2001, long], ...(TARGET === 'peebee' ? [['Ray', 2002, 12]] : [])])
      for (const i of l.slice(0, 2)) {
        const [m] = (await api.post(`/Items/${i.Id}/PlaybackInfo?userId=${api.userId}`, { DeviceProfile: { DirectPlayProfiles: [{ Type: 'Video' }], TranscodingProfiles: BROWSER.TranscodingProfiles } })).json.MediaSources; assert.deepEqual([m.SupportsDirectPlay, m.VideoType], [false, 'Dvd'])
        const p = await open(api, m.TranscodingUrl); assert.ok(Math.abs(p.lengths.reduce((a, b) => a + b) - long) < 0.5)
        // The end is in the second file, and it is blue.
        const f = join(tmp, 'disc.ts'); writeFileSync(f, await segment(api, p.segments.at(-2))); const [red, , blue] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-frames:v', '1', '-vf', 'scale=1:1,format=rgb24', '-f', 'rawvideo', '-']); assert.equal(blue > red, TARGET === 'peebee', `${red} ${blue}`)
        assert.ok((await api.get(`/Videos/${i.Id}/stream?static=true`)).status >= 400); assert.equal((await api.get(`/Items/${i.Id}/Download`)).status, 400)
      }
    } finally { await api.del('/Library/VirtualFolders?name=Discs&refreshLibrary=true') }
  })
  test('LIB-750 LIB-751 LIB-752 DIFF-7500 changing a library', async () => {
    const at = '/Library/VirtualFolders', root = mkdtempSync(join(tmp, 'change-')), one = join(root, 'one'), two = join(root, 'two'), put = (d, n) => { mkdirSync(join(d, n), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(d, n, `${n}.mp4`)) }; put(one, 'First Wave (2001)'); put(two, 'Second Wave (2002)')
    assert.equal((await addLibrary(api, 'Waves', 'movies', one)).status, 204); const has = async n => names(await api.movies()).includes(n), lib = async n => (await api.get(at)).json.find(l => l.Name === n)
    await scan(api, 'the first', () => has('First Wave')); const first = await api.movie('First Wave'); await api.watched(first.Id)
    const name = async (from, to) => (await api.post(`${at}/Name?name=${from}&newName=${to}`)).status; assert.deepEqual([await name('Waves', 'Movies'), await name('Nope', 'x'), await name('Waves', ''), await name('Waves', 'Swell'), await name('Waves', 'x')], [409, 404, 400, 204, 404])
    const path = async (Name, Path, more = '') => (await api.post(`${at}/Paths${more}`, { Name, PathInfo: { Path } })).status; assert.deepEqual([await path('Swell', join(root, 'no')), await path('Nope', two), await path('Swell', undefined), await path('Swell', two, '?refreshLibrary=true')], [404, 404, 400, 204])
    await until('the second', () => has('Second Wave')); await until('what was watched', async () => (await api.state(first.Id)).Played); assert.deepEqual([(await lib('Swell')).Locations.sort(), (await api.movie('First Wave')).Id, (await api.get('/UserViews')).json.Items.some(i => i.Name === 'Waves')], [[one, two], first.Id, differs({ jellyfin: true, peebee: false })])
    const { ItemId: Id, LibraryOptions: o } = await until('its ID', async () => { const l = await lib('Swell'); return l.ItemId && l }); assert.equal((await api.post(`${at}/LibraryOptions`, { Id, LibraryOptions: { ...o, EnableRealtimeMonitor: true } })).status, 204); assert.equal((await lib('Swell')).LibraryOptions.EnableRealtimeMonitor, true); assert.equal((await api.post(`${at}/LibraryOptions`, { Id: NOWHERE, LibraryOptions: o })).status, 404)
    assert.ok((await api.get('/Library/MediaFolders')).json.Items.some(i => i.Name === 'Swell')); assert.ok((await api.get('/Library/PhysicalPaths')).json.includes(two)); assert.ok((await api.get('/Libraries/AvailableOptions?libraryContentType=movies')).json.TypeOptions[0].ImageFetchers.some(f => f.Name === 'Screen Grabber'))
    const off = async (n, d) => (await api.del(`${at}/Paths?name=${n}&path=${encodeURIComponent(d)}&refreshLibrary=true`)).status; assert.deepEqual([await off('Nope', one), await off('Swell', ''), await off('Swell', one)], [404, 400, 204]); await until('the first to go', async () => !(await has('First Wave')))
    assert.ok(existsSync(join(one, 'First Wave (2001)'))); assert.ok(await has('Second Wave')); assert.equal((await api.del(`${at}?name=Swell&refreshLibrary=true`)).status, 204); await until('the second to go', async () => !(await has('Second Wave')))
  })
  test('LIB-757 LIB-758 DIFF-7503 DIFF-7504 DIFF-7505 DIFF-7506 deleting films and shows', async () => {
    const root = join(tmp, 'to-delete'), films = join(root, 'films'), shows = join(root, 'shows'), away = join(root, 'away')
    const put = (...names) => { for (const n of names) { const f = join(root, n); mkdirSync(dirname(f), { recursive: true }); if (n.endsWith('.mp4')) copyFileSync(file('A Green Sea (2005)'), f); else writeFileSync(f, 'x') } }
    put('films/Own (2001)/Own (2001).mp4', 'films/Own (2001)/Own (2001).en.srt', 'films/Own (2001)/notes.txt', 'films/Own (2001)/extras/more.txt', 'films/Two (2002)/Two (2002) - 1080p.mp4', 'films/Two (2002)/Two (2002) - 720p.mp4', 'films/Red (2003)/Red (2003).mp4', 'films/Blue (2004)/Blue (2004).mp4')
    put('films/Loose (2005).mp4', 'films/Loose (2005).en.srt', 'films/Loose (2005).nfo', 'films/Loose (2005)-poster.jpg', 'films/Loosely (2006).mp4', 'films/Loosely (2006).en.srt', 'films/readme.txt', 'films/Outer (2007)/Outer (2007).mp4', 'films/Outer (2007)/Inner (2008)/Inner (2008).mp4', 'away/Linked (2009)/Linked (2009).mp4')
    put(...['Alpha', 'Beta', 'Flat'].flatMap(s => [1, 10].map(e => `shows/${s}/${s === 'Flat' ? '' : 'Season 1/'}${s} S01E${e}.mp4`)), 'shows/Alpha/Season 1/Alpha S01E1.srt', 'shows/Alpha/Season 1/Alpha S01E1-thumb.jpg', 'shows/Alpha/Season 1/Alpha S01E10.srt', 'shows/Alpha/Season 2/Alpha S02E01.mp4', 'shows/Alpha/poster.jpg', 'shows/Beta/tvshow.nfo'); symlinkSync(join(away, 'Linked (2009)'), join(films, 'Linked (2009)'))
    const tree = (at = '') => readdirSync(join(root, at), { withFileTypes: true }).flatMap(e => e.isDirectory() ? tree(join(at, e.name)) : [join(at, e.name)]).sort(); let was = tree(); const gone = () => { const now = tree(), d = was.filter(x => !now.includes(x)); was = now; return d }
    assert.deepEqual([(await addLibrary(api, 'Deleting', 'movies', films)).status, (await addLibrary(api, 'Deleting shows', 'tvshows', shows)).status], [204, 204]); const libraries = (await api.get('/Library/VirtualFolders')).json, of = n => libraries.find(l => l.Name === n).ItemId
    try {
      const all = async () => (await api.items('recursive=true&includeItemTypes=Movie,Series,Season,Episode&fields=Path,CanDelete')).Items.filter(i => i.Path?.startsWith(root)), at = async (end, kind) => (await all()).find(i => i.Path.endsWith(end) && (!kind || i.Type === kind)), listed = async i => (await api.get(`/Items/${i.Id}`)).status === 200
      await scan(api, 'what will be deleted', async () => (await all()).filter(i => ['Movie', 'Episode'].includes(i.Type) && (i.RunTimeTicks > 0)).length === 9 + 7)
      const del = async (i, who = api) => { const r = await who.del(`/Items/${i.Id}`); return r.status }, sure = async (i, files) => { assert.equal(i.CanDelete, true, i.Name); assert.equal(await del(i), 204); assert.deepEqual([gone(), await listed(i)], [files.sort(), false]) }
      // Who may.
      const own = await at('Own (2001).mp4'), policy = async who => (await api.get(`/Users/${who.userId}`)).json.Policy, allow = async (who, more) => assert.equal((await api.post(`/Users/${who.userId}/Policy`, { ...await policy(who), ...more })).status, 204), can = async (who, i) => [(await who.item(i.Id)).CanDelete, await del(i, who)]
      assert.equal((await api.post('/Users/New', { Name: 'cleaner', Password: 'cleaner-Pass' })).status, 200); const kid = await new Api(api.url, 'cleaner').as('cleaner', 'cleaner', 'cleaner-Pass'); assert.equal((await policy(api)).EnableContentDeletion, true); assert.deepEqual(await can(kid, own), [false, 401])
      await allow(kid, { IsAdministrator: true }); assert.deepEqual(await can(kid, own), [false, 401]); await allow(kid, { IsAdministrator: false, EnableContentDeletionFromFolders: [of('Deleting shows')] }); assert.deepEqual(await can(kid, own), [false, 401]); assert.deepEqual([gone(), (await policy(kid)).EnableContentDeletionFromFolders], [[], [of('Deleting shows')]])
      const first = await at('Alpha S01E1.mp4'); assert.deepEqual(await can(kid, first), [true, 204]); assert.deepEqual(gone(), ['1-thumb.jpg', '1.mp4', '1.srt', ...differs({ jellyfin: ['10.srt'], peebee: [] })].map(e => `shows/Alpha/Season 1/Alpha S01E${e}`).sort())
      await allow(kid, { EnableContentDeletion: true, EnableContentDeletionFromFolders: [] }); assert.deepEqual(await can(kid, await at('Red (2003).mp4')), [true, 204]); gone()
      // Films.
      await sure(own, ['Own (2001).en.srt', 'Own (2001).mp4', 'extras/more.txt', 'notes.txt'].map(f => `films/Own (2001)/${f}`)); assert.equal(existsSync(join(films, 'Own (2001)')), false)
      const two = await api.item((await at('p.mp4', 'Movie')).Id); assert.equal((await api.del(`/Items/${two.MediaSources.find(m => m.Id !== two.Id).Id}`)).status, 204); assert.equal(gone().length, 2)
      await sure(await at('Loose (2005).mp4'), ['-poster.jpg', '.en.srt', '.mp4', '.nfo'].map(e => `films/Loose (2005)${e}`))
      await sure(await at('Outer (2007).mp4'), [...differs({ jellyfin: ['Inner (2008)/Inner (2008).mp4'], peebee: [] }), 'Outer (2007).mp4'].map(f => `films/Outer (2007)/${f}`)); await sure(await at('Linked (2009).mp4'), ['films/Linked (2009)'])
      // Shows.
      const season = (await api.get(`/Shows/${(await at('/Alpha', 'Series')).Id}/Seasons`)).json.Items.find(s => s.IndexNumber === 1); assert.equal(await del(season), 204); assert.deepEqual([gone(), existsSync(join(shows, 'Alpha/Season 1')), await listed(season)], [[...differs({ jellyfin: [], peebee: ['Alpha S01E10.srt'] }), 'Alpha S01E10.mp4'].map(f => `shows/Alpha/Season 1/${f}`).sort(), false, false])
      await sure(await at('/Beta', 'Series'), ['Season 1/Beta S01E1.mp4', 'Season 1/Beta S01E10.mp4', 'tvshow.nfo'].map(f => `shows/Beta/${f}`)); const flat = (await api.get(`/Shows/${(await at('/Flat', 'Series')).Id}/Seasons?fields=CanDelete`)).json.Items[0]; assert.deepEqual([flat.CanDelete, await del(flat)], [false, 401])
      assert.deepEqual([(await api.del(`/Items/${of('Deleting')}`)).status, (await api.del(`/Items/${NOWHERE}`)).status, (await api.del('/Items')).status, gone()], [401, 404, 204, []])
      // Several.
      const some = [await at('Loosely (2006).mp4'), await at('Flat S01E1.mp4')]; assert.equal((await api.del(`/Items?ids=${some.map(i => i.Id)},${NOWHERE}`)).status, 404); const early = gone(), both = ['films/Loosely (2006).en.srt', 'films/Loosely (2006).mp4', 'shows/Flat/Flat S01E1.mp4']; assert.deepEqual(early, differs({ jellyfin: both, peebee: [] }))
      if (TARGET === 'peebee') { assert.equal((await api.del(`/Items?ids=${some.map(i => i.Id)}`)).status, 204); assert.deepEqual([gone(), await listed(some[0]), await listed(some[1])], [both, false, false]) }
      // One twice, and a show with one of its episodes.
      const rest = [await at('/Alpha', 'Series'), await at('Alpha S02E01.mp4')]; assert.equal((await api.del(`/Items?ids=${[...rest, rest[0]].map(i => i.Id)}`)).status, differs({ jellyfin: 404, peebee: 204 })); assert.deepEqual([gone(), await listed(rest[0]), await listed(rest[1])], [['shows/Alpha/Season 2/Alpha S02E01.mp4', 'shows/Alpha/poster.jpg'], false, false])
      // Another folder takes the film's place, and the server is asked before it can notice.
      const blue = await at('Blue (2004).mp4'), dir = join(films, 'Blue (2004)'); put('away/Mine/Blue (2004).mp4', 'away/Mine/dear.txt'); writeFileSync(join(away, 'Mine/Blue (2004).mp4'), 'not that film'); was = tree(); renameSync(dir, join(root, 'moved')); symlinkSync(join(away, 'Mine'), dir); const status = await del(blue)
      if (TARGET === 'peebee') assert.ok([404, 409].includes(status), `${status}`); assert.deepEqual(readdirSync(join(away, 'Mine')).sort(), ['Blue (2004).mp4', 'dear.txt']); assert.ok(existsSync(join(root, 'moved/Blue (2004).mp4')) && existsSync(join(films, 'readme.txt')) && existsSync(join(away, 'Linked (2009)/Linked (2009).mp4')))
    } finally { for (const n of ['Deleting', 'Deleting shows']) await api.del(`/Library/VirtualFolders?name=${n}`) }
  })
  test('LIB-753 LIB-754 LIB-755 LIB-756 DIFF-7501 DIFF-7502 BROWSE-5310 changing what is known about a film', async () => {
    await extraOne(); const id = (await has('Extra One')).Id, change = async (more, of = id, who = api) => (await who.post(`/Items/${of}`, { ...(await api.item(of)), ...more })).status, was = await api.item(id)
    if (TARGET === 'peebee') for (const bad of [{ CommunityRating: 'nan' }, { ProductionYear: 'soon' }, { Tags: 'wet' }, { Name: 5 }]) assert.equal(await change(bad), 400, JSON.stringify(bad))
    const kid = (await api.post('/Users/New', { Name: 'editkid', Password: 'kid-Pass' })).json, k = await api.as('editkid', 'editkid', 'kid-Pass'); assert.equal((await api.post(`/Users/${kid.Id}/Policy`, { ...kid.Policy, MaxParentalRating: 10, BlockedTags: ['scary'] })).status, 204); const sees = async () => (await k.movies()).Items.some(i => i.Id === id)
    assert.deepEqual([await change({}, id, k), (await api.post(`/Items/${NOWHERE}`, was)).status, (await k.post(`/Items/${id}/Refresh`)).status, (await k.get(`/Items/${id}/MetadataEditor`)).status, await sees()], [403, 404, 403, 403, true])
    const said = { Name: 'The Long One', OriginalTitle: 'Marea', ProductionYear: 1999, Overview: 'Of water.', OfficialRating: 'TV-14-LV', CommunityRating: 7.5, Tags: ['wet'], Taglines: ['Splash'], ProviderIds: { Imdb: 'tt123' } }, look = async () => { const i = await api.item(id); return Object.fromEntries([...Object.keys(said), 'SortName'].map(n => [n, i[n]])) }
    // As Jellyfin's web client sends it.
    assert.equal(await change({ ...said, ForcedSortName: 'zzz', ProductionYear: '1999', CommunityRating: '7.5', CriticRating: '', PremiereDate: null, ProviderIds: { Imdb: 'tt123', Tmdb: '' } }), 204); const now = { ...said, SortName: 'zzz' }; assert.deepEqual(await look(), now); assert.equal(await sees(), false)
    assert.equal(await change({ Genres: ['Sea', 'Drama'], Studios: [{ Name: 'Kelp' }], People: [{ Name: 'Ann Chovy', Role: 'Cook', Type: 'Actor' }] }), 204); const made = async () => { const i = await api.item(id); return [i.Genres, i.GenreItems.map(g => g.Name), i.Studios.map(x => x.Name), i.People.map(x => [x.Name, x.Role, x.Type])] }, cast = [['Sea', 'Drama'], ['Sea', 'Drama'], ['Kelp'], [['Ann Chovy', 'Cook', 'Actor']]]; assert.deepEqual(await made(), cast)
    assert.deepEqual([names(await api.items('recursive=true&searchTerm=long one')), names(await api.movies()).at(-1), (await api.items('recursive=true&includeItemTypes=Movie&years=1999')).Items.length], [['The Long One'], 'The Long One', 1])
    // And found by it.
    assert.equal(await change({ PremiereDate: '1999-05-01T00:00:00.0000000Z' }), 204); for (const [q, yes] of [['tags=x%7CWet', true], ['tags=x', false], ['officialRatings=TV-14-LV%7CG', true], ['officialRatings=G', false], ['hasOfficialRating=true', true], ['hasOfficialRating=false', false], ['minCommunityRating=7.5', true], ['minCommunityRating=7.6', false], ['minPremiereDate=1999-05-01T00:00:00Z', true], ['minPremiereDate=1999-05-02T00:00:00Z', false], ['maxPremiereDate=1999-05-01T00:00:00Z', true], ['maxPremiereDate=1999-04-30T00:00:00Z', false]]) assert.equal((await api.movies(q)).Items.some(i => i.Id === id), yes, q)
    const offers = async who => { const all = []; for (const v of (await who.get(`/UserViews?userId=${who.userId}`)).json.Items.filter(v => v.CollectionType === 'movies')) all.push((await who.get(`/Items/Filters?userId=${who.userId}&parentId=${v.Id}&includeItemTypes=Movie`)).json); return [all.flatMap(f => f.Tags), all.flatMap(f => f.OfficialRatings)] }; assert.deepEqual([await offers(api), await offers(k)], [[['wet'], ['TV-14-LV']], [[], []]]); assert.equal(await change({ PremiereDate: null }), 204)
    await api.post('/Library/Refresh'); await until('the scan', async () => (await api.get('/Library/VirtualFolders')).json.every(l => l.RefreshStatus !== 'Active')); await server.restart(); assert.deepEqual([await look(), await made()], [now, cast])
    assert.equal((await api.post(`/Items/${id}`, { Name: 'Bare' })).status, 204); const bare = await look(); assert.deepEqual([bare.Name, bare.ProductionYear, bare.Overview, bare.OfficialRating, bare.Tags, bare.ProviderIds], ['Bare', undefined, undefined, undefined, ['wet'], { Imdb: 'tt123' }]); assert.equal(await sees(), true)
    assert.equal(await change({ Tags: ['Scary'] }), 204); assert.equal(await sees(), false)
    const [e] = await api.episodes(), show = e.SeriesId, [ep, sh] = [await api.item(e.Id), await api.item(show)]; assert.deepEqual([await change({ Name: 'Finny', OfficialRating: 'TV-MA' }, show), await change({ Name: 'Pilot', IndexNumber: 9 }, e.Id)], [204, 204])
    const eps = await api.episodes(), pilot = eps.find(x => x.Id === e.Id); assert.deepEqual([pilot.SeriesName, pilot.Name, pilot.IndexNumber, pilot.OfficialRating, eps.findIndex(x => x.Id === e.Id), (await k.items('recursive=true&includeItemTypes=Series,Episode')).Items.length], ['Finny', 'Pilot', 9, 'TV-MA', 1, 0])
    for (const x of [sh, ep]) assert.equal((await api.post(`/Items/${x.Id}`, x)).status, 204)
    const forget = async () => assert.equal((await api.post(`/Items/${id}/Refresh?metadataRefreshMode=FullRefresh&replaceAllMetadata=true`)).status, 204), name = async () => (await api.item(id)).Name
    await forget(); await until('the tags to go', async () => !(await api.item(id)).Tags.length); await until('its name', async () => (await name()) === differs({ jellyfin: 'Bare', peebee: was.Name })); assert.equal((await api.item(id)).ProductionYear, differs({ jellyfin: undefined, peebee: was.ProductionYear }))
    assert.equal(await change({ Name: '', ProductionYear: was.ProductionYear }), 204); if (TARGET === 'jellyfin') { assert.equal(await name(), ''); await forget() } await until('its name again', async () => (await name()) === was.Name)
    const r = (await k.get('/Localization/ParentalRatings')).json, editor = (await api.get(`/Items/${id}/MetadataEditor`)).json; assert.deepEqual([r.length, r.find(x => x.Name === 'TV-14-LV').RatingScore, r[0].Name, editor.ParentalRatingOptions.length, editor.Cultures.length > 100, editor.Countries.length > 100], [56, { score: 14, subScore: 1 }, 'Unrated', 56, true, true])
    assert.equal((await api.del(`/Users/${kid.Id}`)).status, 204)
  })
  test('LIB-8 removing a library leaves the files alone', async () => {
    await extraOne(); assert.equal((await api.del('/Library/VirtualFolders?name=Extra&refreshLibrary=true')).status, 204)
    await until('its films to go', async () => !(await has('Extra One')))
    assert.ok(existsSync(join(dir, 'Extra One (2001)/Extra One (2001).mp4'))); assert.equal((await api.movies()).TotalRecordCount, 5)
  })
  test('SHOW-10 DIFF-1132 shows that were only begun', async () => {
    const root = mkdtempSync(join(tmp, 'begun-')), long = file('Long Drift (2010)'); for (const s of ['Halfway', 'Untouched', 'Under Way']) { mkdirSync(join(root, s, 'Season 01'), { recursive: true }); for (const e of [1, 2]) copyFileSync(long, join(root, s, 'Season 01', `${s} S01E0${e}.mp4`)) }
    assert.equal((await addLibrary(api, 'Begun', 'tvshows', root)).status, 204); const lib = (await api.get('/UserViews')).json.Items.find(v => v.Name === 'Begun').Id, own = async (q = '') => (await api.items(`recursive=true&parentId=${lib}&${q}`)).Items
    await scan(api, 'the shows', async () => { const e = await own('includeItemTypes=Episode'); return e.length === 6 && e.every(i => i.RunTimeTicks) }); const id = async n => (await own()).find(i => i.Name === n).Id
    const up = async (q = '') => (await api.get(`/Shows/NextUp?userId=${api.userId}&parentId=${lib}${q}`)).json.Items.map(i => i.Name).sort()
    await api.watchTo(await id('Halfway S01E01'), 100); await api.watched(await id('Under Way S01E01')); assert.deepEqual(await up(), ['Halfway S01E01', 'Under Way S01E02'])
    assert.deepEqual(await up('&enableResumable=false'), ['Under Way S01E02']); assert.deepEqual(await up('&nextUpDateCutoff=2099-01-01T00:00:00Z'), []); assert.deepEqual(await up(`&seriesId=${await id('Untouched')}`), ['Untouched S01E01'])
    const kinds = r => [...new Set((r.json.Items ?? r.json).map(i => i.Type))].sort(); assert.deepEqual(kinds(await api.get(`/UserItems/Resume?userId=${api.userId}&parentId=${lib}`)), differs({ jellyfin: ['Episode', 'Season', 'Series'], peebee: ['Episode'] }))
    await api.watched(await id('Halfway S01E01'), false); await api.watched(await id('Under Way S01E01'), false);
    assert.equal((await api.del('/Library/VirtualFolders?name=Begun')).status, 204)
  })
  test('APPS-170 dates that leave something out', async () => {
    const ask = d => Promise.all([`/Shows/NextUp?userId=${api.userId}&nextUpDateCutoff=`, '/Items?recursive=true&includeItemTypes=Movie&minDateLastSaved='].map(async u => { const r = await api.get(u + encodeURIComponent(d)); return r.status === 200 ? r.json.Items.length > 0 : r.status })), [first] = await api.episodes(); await api.watched(first.Id)
    for (const d of ['2001-12-25', '2001-12-25T10:00', '2001-12-25T10:00:00', '2001-12-25T10:00:00.123', '2001-12-25 10:00:00']) assert.deepEqual(await ask(d), [true, true], d)
    assert.deepEqual(await ask('2099-01-01'), [false, false]); for (const d of ['junk', '2001-13-45', '2001']) assert.deepEqual(await ask(d), [400, 400], d); await api.watched(first.Id, false)
  })
  // Last, because its libraries stay.
  test('IMG-3 pictures of shows, and by other names', async () => {
    const poster = `${MEDIA}/movies/Red Tide (2019)/poster.jpg`, png = join(tmp, 'p.png')
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', poster, png])
    const root = mkdtempSync(join(tmp, 'pictured-')), at = (...p) => { const d = join(root, ...p); mkdirSync(d, { recursive: true }); return d }
    for (const [n, from, as] of [['Pic One (2001)', poster, 'folder.jpg'], ['Pic Two (2001)', poster, 'cover.jpg'], ['Pic Three (2001)', png, 'poster.png']]) {
      copyFileSync(file('A Green Sea (2005)'), join(at('films', n), `${n}.mp4`)); copyFileSync(from, join(at('films', n), as))
    }
    copyFileSync(file('A Green Sea (2005)'), join(at('shows', 'Pic Show (2001)', 'Season 01'), 'Pic Show S01E01.mp4')); copyFileSync(poster, join(at('shows', 'Pic Show (2001)'), 'poster.jpg'))
    assert.equal((await addLibrary(api, 'Pictured films', 'movies', at('films'))).status, 204); assert.equal((await addLibrary(api, 'Pictured shows', 'tvshows', at('shows'))).status, 204)
    const pictured = async () => (await api.items('recursive=true&includeItemTypes=Movie,Series&searchTerm=pic')).Items
    await scan(api, 'the pictures', async () => (await pictured()).filter(i => i.ImageTags.Primary).length === 4)
    for (const i of await pictured()) { const r = await api.anon().get(`/Items/${i.Id}/Images/Primary`, { anonymous: true }); assert.equal(r.status, 200, i.Name); assert.match(r.type, i.Name.includes('Three') ? /png/ : /jpeg/, i.Name) }
  })
  test('IMG-760 IMG-761 IMG-762 DIFF-767 DIFF-768 DIFF-769 backdrops, logos and the pictures of episodes', async () => {
    // Each picture has a width of its own, by which it is known again.
    const root = mkdtempSync(join(tmp, 'art-')), films = join(root, 'films'), shows = join(root, 'shows'), widths = {}; let w = 100
    const pic = (...p) => { const f = join(...p), n = `${w += 2}`; mkdirSync(join(f, '..'), { recursive: true }); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=blue:size=${n}x60`, '-frames:v', '1', f]); widths[n] = p.slice(1).join('/') }
    const film = (n, ...pics) => { mkdirSync(join(films, n), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(films, n, `${n}.mp4`)); for (const p of pics) pic(films, n, p.replace('NAME', n)) }
    film('Art All (2001)', 'backdrop2.jpg', 'backdrop.jpg', 'extrafanart/b.jpg', 'extrafanart/a.jpg', 'art.jpg', 'background.jpg', 'fanart-2.jpg', 'fanart.jpg', 'NAME-backdrop.jpg', 'NAME-logo.png', 'logo.png', 'thumb.jpg', 'landscape.jpg', 'banner.jpg', 'clearart.png', 'discart.png', 'poster.jpg', 'NAME.jpg')
    film('Art Twice (2001)', 'NAME-fanart.jpg', 'folder.jpg', 'NAME-poster.jpg'); film('Art Dash (2001)', 'backdrop-1.jpg', 'movie.jpg'); film('Art None (2001)', 'notes.jpg')
    const show = 'Art Show (2002)'; for (const [d, n] of [['Season 1', 'S01E01'], ['Season 1', 'S01E02'], ['Season 1', 'S01E03'], ['Season 2', 'S02E01']]) { mkdirSync(join(shows, show, d), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(shows, show, d, `Art Show ${n}.mp4`)) }
    for (const p of ['backdrop.jpg', 'logo.png', 'landscape.jpg', 'poster.jpg', 'season01-poster.jpg', 'season02-fanart.jpg', 'Season 1/poster.jpg', 'Season 2/folder.jpg', 'Season 1/Art Show S01E01-thumb.jpg', 'Season 1/Art Show S01E02.jpg']) pic(shows, show, p)
    const add = (name, type, path) => api.post(`/Library/VirtualFolders?name=${name}&collectionType=${type}&refreshLibrary=false`, { LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: path }], TypeOptions: ['Movie', 'Series', 'Season', 'Episode'].map(Type => ({ Type, MetadataFetchers: [], ImageFetchers: [] })) } })
    assert.equal((await add('ArtFilms', 'movies', films)).status, 204); assert.equal((await add('ArtShows', 'tvshows', shows)).status, 204)
    const all = async () => (await api.items('recursive=true&includeItemTypes=Movie,Series,Season,Episode&fields=Path&limit=10000')).Items.filter(i => i.Path?.startsWith(root)); await scan(api, 'the art', async () => { const x = await all(); return x.length === 11 && x.filter(i => i.RunTimeTicks > 0).length === 8 })
    const items = await all(), find = n => items.find(i => i.Name === n || i.Name.startsWith(`${n} (`)), get = (i, p) => api.anon().get(`/Items/${i.Id}/Images/${p}`, { anonymous: true })
    const which = async (i, p) => { const r = await get(i, p); if (r.status !== 200) return r.status; const f = join(tmp, 'which'); writeFileSync(f, r.buf); return widths[probe(f).streams[0].width].replace(/^[^/]*\//, '').replace(i.Name, 'NAME').replace(/\.(jpg|png)$/, '') }
    const main = find('Art All'), back = []; for (let n = 0; n < main.BackdropImageTags.length; n++) back.push(await which(main, `Backdrop/${n}`))
    if (TARGET === 'jellyfin') back.splice(4, 2, ...back.slice(4, 6).sort()) // As the disk has them.
    assert.deepEqual(back.map(b => b.replace(/^Art All \(2001\)/, 'NAME')), ['fanart', 'fanart-2', 'background', 'art', 'extrafanart/a', 'extrafanart/b', 'NAME-backdrop', 'backdrop', 'backdrop2']); assert.equal(new Set(main.BackdropImageTags).size, 9)
    assert.deepEqual(Object.keys(main.ImageTags).sort(), ['Art', 'Banner', 'Disc', 'Logo', 'Primary', 'Thumb'])
    const named = async (i, ...kinds) => Promise.all(kinds.map(async (k, n) => { await sleep(n * 30); return String(await whichIn(i, k, n)).replace(/^Art \w+ \(2001\)/, 'NAME') })), whichIn = async (i, k, n) => { const r = await get(i, k); if (r.status !== 200) return r.status; const f = join(tmp, `which${n}`); writeFileSync(f, r.buf); return widths[probe(f).streams[0].width].replace(/^[^/]*\//, '').replace(/\.(jpg|png)$/, '') }
    assert.deepEqual(await named(main, 'Primary', 'Logo', 'Thumb', 'Banner', 'Art', 'Disc', 'Backdrop', 'Backdrop?imageIndex=1', 'Backdrop/9', 'Logo/1'), ['NAME', 'NAME-logo', 'landscape', 'banner', 'clearart', 'discart', 'fanart', 'fanart-2', '404', '404'])
    const small = await get(main, `Backdrop/3?maxWidth=50&tag=${main.BackdropImageTags[3]}`), f = join(tmp, 'small'); writeFileSync(f, small.buf); assert.equal(probe(f).streams[0].width, 50)
    const twice = find('Art Twice'); assert.equal(twice.BackdropImageTags.length, differs({ jellyfin: 2, peebee: 1 })); assert.deepEqual(await named(twice, 'Backdrop', 'Primary'), ['NAME-fanart', 'NAME-poster'])
    const dash = find('Art Dash'); assert.equal(dash.BackdropImageTags.length, differs({ jellyfin: 0, peebee: 1 })); assert.deepEqual(await named(dash, 'Primary'), ['movie'])
    const none = find('Art None'); assert.deepEqual(none.BackdropImageTags, []); assert.deepEqual(await named(none, 'Backdrop', 'Logo'), ['404', '404'])
    const filter = async t => (await api.items(`recursive=true&includeItemTypes=Movie&imageTypes=${t}&searchTerm=art&limit=1000`)).Items.map(i => i.Name).filter(n => / \(2001\)$|^Art/.test(n)).length; assert.equal(await filter('Logo'), 1); assert.equal(await filter('Backdrop'), differs({ jellyfin: 2, peebee: 3 }))
    // The show, its seasons and its episodes.
    const s = items.find(i => i.Type === 'Series'), [one, two] = items.filter(i => i.Type === 'Season').sort((a, b) => a.IndexNumber - b.IndexNumber), [e1, e2, e3, e4] = items.filter(i => i.Type === 'Episode').sort((a, b) => a.Path < b.Path ? -1 : 1)
    assert.deepEqual(await named(s, 'Primary', 'Logo', 'Thumb', 'Backdrop'), ['poster', 'logo', 'landscape', 'backdrop']); assert.deepEqual(await named(one, 'Primary', 'Backdrop'), ['season01-poster', '404']); assert.deepEqual(await named(two, 'Primary', 'Backdrop'), ['Season 2/folder', 'season02-fanart'])
    assert.deepEqual(await named(e1, 'Primary'), ['Season 1/Art Show S01E01-thumb']); assert.deepEqual(await named(e2, 'Primary'), ['Season 1/Art Show S01E02'])
    for (const i of [one, e1, e3, e4]) assert.deepEqual([i.ParentBackdropItemId, i.ParentBackdropImageTags, i.ParentLogoItemId, i.ParentLogoImageTag, i.ParentThumbItemId, i.ParentThumbImageTag, i.SeriesPrimaryImageTag], [i === e4 ? two.Id : s.Id, i === e4 ? two.BackdropImageTags : s.BackdropImageTags, s.Id, s.ImageTags.Logo, s.Id, s.ImageTags.Thumb, s.ImageTags.Primary], i.Name)
    assert.equal(two.ParentBackdropItemId, undefined)
    // One that changes gets a new tag, and one that goes is gone.
    rmSync(join(films, 'Art Twice (2001)', 'Art Twice (2001)-fanart.jpg')); await sleep(20); pic(films, 'Art Dash (2001)', 'logo.png')
    await scan(api, 'the changes', async () => { const x = await all(), n = k => x.find(i => i.Name.startsWith(k)); return n('Art Dash').ImageTags.Logo && !n('Art Twice').BackdropImageTags.length })
  })
  test('IMG-8 a picture from the film itself', async () => {
    const root = mkdtempSync(join(tmp, 'still-')), ff = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a]), at = (...p) => { mkdirSync(join(root, ...p.slice(0, -1)), { recursive: true }); return join(root, ...p) }
    // Red for a second, then green, and blue from the ninth second on. About a tenth of 20 s is in the green.
    const film = join(tmp, 'still.mp4'), cover = join(tmp, 'still.jpg'), clip = c => ['-f', 'lavfi', '-t', `${{ red: 1, green: 7, blue: 12 }[c]}`, '-i', `color=${c}:size=320x180:rate=10`]
    ff(...clip('red'), ...clip('green'), ...clip('blue'), '-filter_complex', 'concat=n=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '10', '-pix_fmt', 'yuv420p', film); ff('-f', 'lavfi', '-i', 'color=white:size=200x300', '-frames:v', '1', cover)
    copyFileSync(film, at('films', 'Still One (2001)', 'Still One (2001).mp4')); copyFileSync(film, at('shows', 'Still Show (2001)', 'Season 01', 'Still Show S01E01.mp4')); copyFileSync(film, at('none', 'Still None (2001)', 'Still None (2001).mp4'))
    ff('-i', film, '-i', cover, '-map', '0', '-map', '1', '-c', 'copy', '-disposition:v:1', 'attached_pic', at('films', 'Still Cover (2001)', 'Still Cover (2001).mp4'))
    const add = (name, kind, dir, from) => api.post(`/Library/VirtualFolders?name=${name}&collectionType=${kind}&refreshLibrary=false`, { LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: join(root, dir) }], TypeOptions: ['Movie', 'Series', 'Season', 'Episode'].map(Type => ({ Type, MetadataFetchers: [], ImageFetchers: from })) } })
    for (const [n, k, d, f] of [['StillFilms', 'movies', 'films', ['Embedded Image Extractor', 'Screen Grabber']], ['StillShows', 'tvshows', 'shows', ['Embedded Image Extractor', 'Screen Grabber']], ['StillNone', 'movies', 'none', []]]) assert.equal((await add(n, k, d, f)).status, 204)
    const found = async () => (await api.items('recursive=true&includeItemTypes=Movie,Episode&searchTerm=still')).Items
    await scan(api, 'the films without pictures', async () => { const f = await found(); return f.length === 4 && f.filter(i => i.ImageTags.Primary).length === 3 })
    const all = await found(), colour = async (n, q = '') => {
      const r = await api.anon().get(`/Items/${all.find(i => i.Name.includes(n)).Id}/Images/Primary${q}`, { anonymous: true }); if (r.status !== 200) return r.status
      assert.match(r.type, /^image\/jpeg/); const f = join(tmp, 'still-got.jpg'); writeFileSync(f, r.buf); const { width, height } = probe(f).streams[0]
      const [red, green, blue] = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'scale=1:1,format=rgb24', '-f', 'rawvideo', '-']); return `${width}x${height} ${[red, green, blue].map(c => c > 90 ? 1 : 0).join('')}`
    }
    assert.equal(await colour('One'), '320x180 010'); assert.equal(await colour('One', '?maxWidth=160'), '160x90 010'); assert.equal(await colour('S01E01'), '320x180 010'); assert.equal(await colour('Cover'), '200x300 111')
    assert.equal(await colour('None'), 404); assert.deepEqual(all.find(i => i.Name.includes('None')).ImageTags, {})
  })
  test('IMG-9 DIFF-762 DIFF-763 DIFF-764 uploading and deleting a picture', async () => {
    const root = mkdtempSync(join(tmp, 'upload-')), pic = (c, f) => { const p = join(tmp, f); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${c}:size=200x300`, '-frames:v', '1', p]); return readFileSync(p) }
    for (const n of ['Upload Bare (2001)', 'Upload Own (2001)']) { mkdirSync(join(root, n)); copyFileSync(file('A Green Sea (2005)'), join(root, n, `${n}.mp4`)) }
    const own = join(root, 'Upload Own (2001)/poster.jpg'), red = pic('red', 'red.jpg'), blue = pic('blue', 'blue.jpg'), white = pic('white', 'white.png'); writeFileSync(own, red)
    assert.equal((await addLibrary(api, 'Upload', 'movies', root)).status, 204)
    const all = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=upload')).Items; await scan(api, 'both films', async () => (await all()).length === 2)
    const item = async n => (await all()).find(i => i.Name.includes(n)), at = async n => `/Items/${(await item(n)).Id}/Images/Primary`, bare = await at('Bare'), mine = await at('Own')
    const send = (path, body, type = 'image/jpeg', who = api) => fetch(api.url + path, { method: 'POST', headers: { Authorization: `MediaBrowser Token="${who.token}"`, ...(type ? { 'Content-Type': type } : {}) }, body }).then(async r => { await r.arrayBuffer(); return r.status }), b64 = b => b.toString('base64')
    const shown = async path => { const r = await api.anon().get(path, { anonymous: true }); return r.status === 200 ? r.buf : r.status }
    assert.equal(await send(bare, b64(blue)), 204); const { Primary } = (await item('Bare')).ImageTags; assert.ok(Primary); assert.ok((await shown(bare)).equals(blue))
    assert.equal(await send(bare, b64(white), 'image/png'), 204); assert.notEqual((await item('Bare')).ImageTags.Primary, Primary); assert.ok((await shown(bare)).equals(white))
    assert.equal(await send(bare, b64(blue), ''), 400); assert.equal(await send(bare, b64(blue), 'text/plain'), 400); assert.equal(await send(`/Items/${NOWHERE}/Images/Primary`, b64(blue)), 404)
    const name = 'uploader'; assert.equal((await api.post('/Users/New', { Name: name, Password: PASS })).status, 200); const other = await new Api(api.url).as('uploader', name, PASS)
    assert.equal(await send(bare, b64(blue), 'image/jpeg', other), 403); assert.equal((await other.del(bare)).status, 403); assert.ok((await shown(bare)).equals(white))
    // DIFF-763
    assert.equal(await send(mine, b64(blue)), 204); assert.ok((await shown(mine)).equals(blue)); await scan(api, 'the films again', async () => true); await until('the scan', async () => (await api.get('/Library/VirtualFolders')).json.every(l => l.RefreshStatus !== 'Active'))
    await until('the picture after a scan', async () => (await shown(mine)).equals(differs({ jellyfin: red, peebee: blue })))
    // DIFF-764: here the first time takes the uploaded one away, and the second time hides the film's own.
    assert.equal((await api.del(mine)).status, 204); if (TARGET === 'peebee') { await until("the film's own picture", async () => { const s = await shown(mine); return s !== 404 && s.equals(red) }); assert.equal((await api.del(mine)).status, 204) }
    assert.equal(await shown(mine), 404); assert.deepEqual((await item('Own')).ImageTags, {}); assert.equal(existsSync(own), differs({ jellyfin: false, peebee: true }))
    assert.equal((await api.del(bare)).status, 204); assert.equal(await shown(bare), 404); assert.deepEqual((await item('Bare')).ImageTags, {}); assert.equal((await api.del(bare)).status, 204)
    // DIFF-762
    assert.equal(await send(bare, b64(Buffer.from('<html>hello</html>'))), differs({ jellyfin: 204, peebee: 400 })); assert.equal(await shown(bare) !== 404, differs({ jellyfin: true, peebee: false }))
  })
  test('IMG-763 IMG-764 IMG-765 DIFF-7602 DIFF-7603 DIFF-7604 DIFF-7605 uploading and deleting other pictures, and the list of them', async () => {
    // Which backdrop is which is down to chance in Jellyfin.
    const chance = TARGET === 'jellyfin', root = mkdtempSync(join(tmp, 'kinds-')), name = 'Kinds (2001)', pic = (w, f, to = tmp) => { const p = join(to, f); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=blue:size=${w}x60`, '-frames:v', '1', p]); return readFileSync(p) }
    mkdirSync(join(root, name)); copyFileSync(file('A Green Sea (2005)'), join(root, name, `${name}.mp4`)); pic(100, 'backdrop.jpg', join(root, name)); pic(102, 'poster.jpg', join(root, name)); const [a, b, c] = [pic(200, 'k1.png'), pic(202, 'k2.jpg'), pic(204, 'k3.jpg')]
    assert.equal((await api.post('/Library/VirtualFolders?name=Kinds&collectionType=movies&refreshLibrary=false', { LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: root }], TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: [] }] } })).status, 204)
    const item = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=kinds')).Items[0]; await scan(api, 'the film', async () => (await item())?.RunTimeTicks > 0); const { Id } = await item(), at = `/Items/${Id}/Images`
    const other = new Api(api.url); assert.equal((await api.post('/Users/New', { Name: 'Kinds', Password: PASS })).status, 200); const plainUser = await other.as('kinds', 'Kinds', PASS)
    const send = (p, body, type = 'image/jpeg', who = api) => fetch(`${api.url}${at}/${p}`, { method: 'POST', headers: { Authorization: `MediaBrowser Token="${who.token}"`, 'Content-Type': type }, body: body.toString('base64') }).then(async r => { await r.arrayBuffer(); return r.status }), del = async (p, who = api) => (await who.del(`${at}/${p}`)).status
    const list = async (who = api) => { const r = await who.get(at); assert.equal(r.status, 200); return r.json }, widths = async () => (await list()).map(i => `${i.ImageType}${i.ImageIndex ?? ''} ${i.Width}`).sort()
    assert.deepEqual(await widths(), ['Backdrop0 100', 'Primary 102'])
    assert.equal(await send('Backdrop', a, 'image/png'), 204); assert.equal(await send('Backdrop/0', b), 204); assert.equal(await send('Logo', a, 'image/png'), 204); assert.equal(await send('Logo', b), 204); assert.equal(await send('Thumb/0', c), 204)
    assert.deepEqual((await widths()).map(w => chance ? w.replace(/\d /, ' ') : w).sort(), ['Backdrop0 100', 'Backdrop1 200', 'Backdrop2 202', 'Logo 202', 'Primary 102', 'Thumb 204'].map(w => chance ? w.replace(/\d /, ' ') : w))
    const i = await item(), all = await list(plainUser); assert.equal(i.BackdropImageTags.length, 3); assert.deepEqual(Object.keys(i.ImageTags).sort(), ['Logo', 'Primary', 'Thumb'])
    for (const p of all) { if (chance && p.ImageType === 'Backdrop') { assert.ok(i.BackdropImageTags.includes(p.ImageTag)); continue } assert.equal(p.ImageTag, p.ImageType === 'Backdrop' ? i.BackdropImageTags[p.ImageIndex] : i.ImageTags[p.ImageType]); assert.equal(p.Height, 60); const r = await api.anon().get(`${at}/${p.ImageType}/${p.ImageIndex ?? 0}`, { anonymous: true }); assert.equal(r.status, 200); assert.equal(r.buf.length, p.Size); assert.ok(p.Path.length > 5) }
    assert.equal((await api.get(`/Items/${NOWHERE}/Images`)).status, 404); assert.equal(await send('Logo', a, 'image/png', plainUser), 403); assert.equal(await del('Logo', plainUser), 403)
    // A scan leaves what was uploaded.
    const backs = async (...want) => { const have = (await widths()).filter(w => /^B/.test(w)).map(w => +w.split(' ')[1]); assert.deepEqual(chance ? have.length : have, chance ? want.length : want) }, again = async () => { await sleep(20); const f = join(root, `Kinds ${Date.now()} (2002).mp4`); copyFileSync(file('A Green Sea (2005)'), f); const n = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=kinds&limit=100')).TotalRecordCount, was = await n(); await scan(api, 'another film', async () => await n() > was) }, find = async () => (await api.get(`/Items/${Id}`)).json
    await again(); assert.equal((await find()).BackdropImageTags.length, 3); assert.equal((await find()).ImageTags.Logo, i.ImageTags.Logo)
    // Jellyfin can put the backdrops in another order after it has already listed the new film.
    await endOfScan()
    // Moving them. Whatever the order is, two of them change places.
    const order = async () => (await widths()).filter(w => /^B/.test(w)).map(w => +w.split(' ')[1]), move = async (p, who = api) => (await who.post(`${at}/${p}`)).status, was = await order(), turned = [was[2], was[1], was[0]], own = readFileSync(join(root, name, 'backdrop.jpg'))
    assert.equal(await move('Backdrop/0/Index?newIndex=2'), 204); assert.deepEqual(await order(), turned)
    for (const p of ['Backdrop/9/Index?newIndex=0', 'Backdrop/0/Index?newIndex=9', 'Backdrop/0/Index?newIndex=-1']) assert.equal(await move(p), 204, p)
    for (const p of ['Backdrop/0/Index', 'Backdrop/0/Index?newIndex=x', 'Logo/0/Index?newIndex=0']) assert.equal(await move(p), 400, p)
    assert.equal(await move('Backdrop/0/Index?newIndex=1', plainUser), 403); assert.deepEqual(await order(), turned)
    if (!chance) { assert.equal(await move('Backdrop/1/Index?newIndex=1'), 204); assert.ok(own.equals(readFileSync(join(root, name, 'backdrop.jpg')))); await again(); assert.deepEqual(await order(), turned) }
    assert.equal(await move('Backdrop/2/Index?newIndex=0'), 204); if (!chance) assert.deepEqual(await order(), was)
    assert.equal(await del('Backdrop/1'), 204); await backs(100, 202); assert.equal(await del('Logo'), 204); assert.equal(await del('Logo'), 204); assert.equal(await del('Backdrop/9'), 204); assert.equal((await find()).ImageTags.Logo, undefined)
    // DIFF-7602: the film's own file.
    const local = join(root, name, 'backdrop.jpg')
    assert.equal(await del('Backdrop'), 204); await backs(202); if (!chance) assert.ok(own.equals(readFileSync(local))); await again(); await backs(202)
    // Jellyfin may have deleted both uploads and kept the film's own file. Leave one upload either way.
    if (chance && existsSync(local)) {
      assert.equal(await del('Backdrop'), 204); await backs()
      assert.equal(await send('Backdrop', b), 204); await backs(202)
    }
    assert.equal(existsSync(local), !chance)
    const [kept] = await order()
    pic(106, 'backdrop.jpg', join(root, name)); await again()
    await until('the new backdrop', async () => { const now = await order(); return now.length === 2 && now.includes(kept) && now.includes(106) })
    await api.del(`/Users/${plainUser.userId}`)
  })
  test('IMG-766 DIFF-7606 DIFF-7607 a picture for the sign-in page', async () => {
    const at = '/Branding/Splashscreen', conf = '/System/Configuration/branding', pic = (c, f) => { const p = join(tmp, f); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${c}:size=160x90`, '-frames:v', '1', p]); return readFileSync(p) }, a = pic('red', 'splash.jpg'), b = pic('blue', 'splash.png')
    const call = (method, { body, type, who = api } = {}) => fetch(api.url + at, { method, headers: { ...(who ? { Authorization: `MediaBrowser Token="${who.token}"` } : {}), ...(type ? { 'Content-Type': type } : {}) }, body: body?.toString('base64') }), see = async () => { const r = await call('GET', { who: null }); return [r.status, r.status === 200 && Buffer.from(await r.arrayBuffer()), r.headers.get('content-type')] }
    const send = async (body, type, who) => (await call('POST', { body, type, who })).status, on = async v => assert.equal((await api.post(conf, { SplashscreenEnabled: v })).status, 204)
    assert.equal((await api.post('/Users/New', { Name: 'Splash', Password: PASS })).status, 200); const other = await new Api(api.url).as('splash', 'Splash', PASS)
    try {
      assert.equal((await see())[0], 404); assert.equal((await call('DELETE')).status, 204); assert.deepEqual([await send(a, 'image/jpeg', other), await send(a, 'image/jpeg', null), await send(a, 'text/plain'), await send(a)], [403, 401, 400, 400])
      if (TARGET === 'peebee') { await on(true); assert.equal((await see())[0], 404); await on(false) }
      assert.equal(await send(Buffer.from('hello there'), 'image/jpeg'), differs({ jellyfin: 204, peebee: 400 }))
      assert.equal(await send(a, 'image/jpeg'), 204); assert.equal((await see())[0], 404, 'it is off'); await on(true); assert.deepEqual(await see(), [200, a, 'image/jpeg'])
      assert.equal(await send(b, 'image/png'), 204); assert.deepEqual(await see(), [200, b, 'image/png']); await on(false); assert.equal((await see())[0], 404); await on(true)
      assert.equal((await call('DELETE', { who: other })).status, 403); assert.equal((await call('DELETE')).status, 204); const [status, left] = await see(); assert.ok(TARGET === 'jellyfin' ? !b.equals(left) : status === 404)
    } finally { await call('DELETE'); await api.post(conf, {}); await api.del(`/Users/${other.userId}`) }
  })
  test('IMG-10 DIFF-765 previews for seeking', async () => {
    // Red, then green from 5 s and blue from 15 s, so that what belongs to 0, 10 and 20 s is told apart.
    const root = mkdtempSync(join(tmp, 'seek-')), name = 'Seek Me (2001)', path = join(root, name, `${name}.mp4`), clip = (c, t, rate = 5) => ['-f', 'lavfi', '-t', `${t}`, '-i', `color=${c}:size=480x200:rate=${rate}`]; mkdirSync(join(root, name))
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...clip('red', 5), ...clip('green', 10), ...clip('blue', 10), '-filter_complex', 'concat=n=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '5', '-pix_fmt', 'yuv420p', path])
    // Only its first picture stands on its own. At 25 fps that picture lasts less than a tenth of a second.
    const still = "Seek That's White (2001)"; mkdirSync(join(root, still)); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...clip('white', 35, 25), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '1000', '-pix_fmt', 'yuv420p', join(root, still, `${still}.mkv`)])
    // One whose pictures that stand on their own are at 0, 10 and 20 s to the point. With its sound, ffmpeg says a hair more.
    const point = 'Seek To The Point (2001)'; if (TARGET === 'peebee') { mkdirSync(join(root, point)); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...clip('red', 10), ...clip('green', 10), ...clip('blue', 5), '-f', 'lavfi', '-t', '25', '-i', 'sine', '-filter_complex', 'concat=n=3', '-c:v', 'libx264', '-preset', 'veryfast', '-g', '50', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(root, point, `${point}.mp4`)]) }
    const add = on => api.post('/Library/VirtualFolders?name=Seek&collectionType=movies&refreshLibrary=false', { LibraryOptions: { EnableRealtimeMonitor: false, EnableTrickplayImageExtraction: on, PathInfos: [{ Path: root }], TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: [] }] } })
    assert.equal((await add(true)).status, 204); const both = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=seek&fields=Trickplay')).Items, find = async () => (await both()).find(i => i.Name.includes('Me'))
    await scan(api, 'both films', async () => (await both()).filter(i => i.RunTimeTicks > 0).length === (TARGET === 'peebee' ? 3 : 2))
    assert.equal(Object.keys((await find()).Trickplay).length, differs({ jellyfin: 0, peebee: 1 }))
    if (TARGET === 'jellyfin') { await api.post(`/ScheduledTasks/Running/${(await api.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshTrickplayImages').Id}`); await until('the previews', async () => (await both()).every(i => Object.keys(i.Trickplay).length)) }
    const i = await find(), { Bandwidth, ...says } = i.Trickplay[i.Id][320]; assert.ok(Bandwidth > 0); assert.deepEqual(says, { Width: 320, Height: 132, TileWidth: 10, TileHeight: 10, ThumbnailCount: 3, Interval: 10000 })
    assert.deepEqual((await api.get(`/Items/${i.Id}`)).json.Trickplay, i.Trickplay); assert.equal((await api.items(`ids=${i.Id}`)).Items[0].Trickplay, undefined)
    const at = `/Videos/${i.Id}/Trickplay`, list = await api.get(`${at}/320/tiles.m3u8`); assert.equal(list.status, 200); assert.match(list.type, /mpegurl/); assert.match(list.text, /#EXT-X-IMAGES-ONLY/); assert.match(list.text, /#EXTINF:30,\s+#EXT-X-TILES:RESOLUTION=320x132,LAYOUT=10x10,DURATION=10\s+0\.jpg\?/)
    const r = await fetch(new URL(list.text.split('\n').find(l => l.startsWith('0.jpg')).trim(), `${api.url}${at}/320/`)), f = join(tmp, 'sheet.jpg'); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /^image\/jpeg/); writeFileSync(f, Buffer.from(await r.arrayBuffer()))
    const { width, height } = probe(f).streams[0]; assert.deepEqual([width, height], [3200, 1320])
    const colours = (f, n) => { const dots = execFileSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', 'format=rgb24,scale=10:10:flags=area', '-f', 'rawvideo', '-']); return Array.from({ length: n }, (_, i) => [...dots.subarray(i * 3, i * 3 + 3)].map(c => c > 90 ? 1 : 0).join('')) }
    assert.deepEqual(colours(f, 3), ['100', '010', '001'])
    const white = (await both()).find(i => i.Name.includes('White')), w = await api.get(`/Videos/${white.Id}/Trickplay/320/0.jpg`); assert.equal(w.status, 200); assert.equal(white.Trickplay[white.Id][320].ThumbnailCount, 4); writeFileSync(f, w.buf); assert.deepEqual(colours(f, 4), Array(4).fill('111'))
    if (TARGET === 'peebee') { const p = (await both()).find(i => i.Name.includes('Point')); writeFileSync(f, (await api.get(`/Videos/${p.Id}/Trickplay/320/0.jpg`)).buf); assert.deepEqual(colours(f, 3), ['100', '010', '001']) }
    for (const p of ['320/1.jpg', '200/0.jpg', '200/tiles.m3u8', `320/0.jpg?mediaSourceId=${NOWHERE}`]) assert.equal((await api.get(`${at}/${p}`)).status, 404, p)
    assert.equal((await api.anon().get(`${at}/320/0.jpg`, { anonymous: true })).status, 401)
  })
  test('IMG-5 IMG-6 IMG-7 DIFF-732 pictures in the size that is asked for', async () => {
    // 600 by 900, 900 by 500, one with transparent parts, and a photo of 600 by 400 that says it has to be turned.
    const root = mkdtempSync(join(tmp, 'sized-')), ff = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', ...a])
    const at = (n, f) => { mkdirSync(join(root, n), { recursive: true }); return join(root, n, f) }
    for (const n of ['Sized Tall (2001)', 'Sized Wide (2001)', 'Sized Clear (2001)', 'Sized Web (2001)', 'Sized Photo (2001)']) copyFileSync(file('A Green Sea (2005)'), at(n, `${n}.mp4`))
    ff('testsrc=size=600x900', '-frames:v', '1', at('Sized Tall (2001)', 'poster.jpg')); ff('testsrc=size=900x500', '-frames:v', '1', at('Sized Wide (2001)', 'poster.jpg')); ff('color=red@0.5:size=400x600,format=rgba', '-frames:v', '1', at('Sized Clear (2001)', 'poster.png')); ff('testsrc=size=400x600', '-frames:v', '1', at('Sized Web (2001)', 'poster.webp'))
    const photo = at('Sized Photo (2001)', 'poster.jpg'), turn = Buffer.from('ffe100224578696600004d4d002a00000008000101120003000000010006000000000000', 'hex'); ff('testsrc=size=600x400', '-frames:v', '1', photo); const dots = readFileSync(photo); writeFileSync(photo, Buffer.concat([dots.subarray(0, 2), turn, dots.subarray(2)]))
    assert.equal((await addLibrary(api, 'Sized', 'movies', root)).status, 204)
    const found = async () => (await api.items('recursive=true&includeItemTypes=Movie&searchTerm=sized')).Items
    await scan(api, 'the sized pictures', async () => (await found()).filter(i => i.ImageTags.Primary).length === 5)
    const all = await found(), get = async (n, q) => api.anon().get(`/Items/${all.find(i => i.Name.includes(n)).Id}/Images/Primary?${q}`, { anonymous: true })
    const seen = async (n, q) => { const r = await get(n, q); assert.equal(r.status, 200, q); const f = join(tmp, 'sized'); writeFileSync(f, r.buf); const s = probe(f).streams[0]; return { size: `${s.width}x${s.height}`, type: r.type, format: s.pix_fmt, bytes: r.buf.length } }
    for (const [n, q, want] of [
      ['Tall', 'fillWidth=150&fillHeight=225&quality=90', '150x225'], ['Tall', 'fillWidth=150', '150x225'], ['Tall', 'fillHeight=225', '150x225'], ['Tall', 'fillWidth=300&fillHeight=300', '300x450'],
      ['Tall', 'maxWidth=100', '100x150'], ['Tall', 'maxHeight=100', '67x100'], ['Tall', 'maxWidth=100&maxHeight=100', '67x100'], ['Tall', 'fillWidth=300&maxWidth=100', '100x150'],
      ['Tall', 'width=120', '120x180'], ['Tall', 'height=120', '80x120'], ['Tall', 'width=120&height=120', '120x120'], ['Tall', 'width=1200', '600x900'], ['Tall', 'fillWidth=9000&fillHeight=9000', '600x900'],
      ['Tall', 'fillWidth=0&fillHeight=-5', '600x900'], ['Wide', 'fillWidth=150&fillHeight=225', '405x225'], ['Wide', 'maxWidth=101', '101x56'], ['Clear', 'maxWidth=101', '101x152'], ['Web', 'fillWidth=150', '150x225'], ['Web', 'maxWidth=900', '400x600']]) assert.equal((await seen(n, q)).size, want, `${n} ${q}`)
    for (const q of ['fillWidth=abc', 'maxWidth=99999999999']) assert.equal((await get('Tall', q)).status, 400, q)
    const [low, high] = [await seen('Tall', 'fillWidth=150&quality=20'), await seen('Tall', 'fillWidth=150&quality=90')]
    assert.ok(low.bytes < high.bytes / 1.5, `${low.bytes} and ${high.bytes}`); assert.match(low.type, /^image\/jpeg/)
    const { buf } = await get('Photo', 'fillWidth=100'), told = buf.includes(turn.subarray(4)); assert.deepEqual([(await seen('Photo', 'fillWidth=100')).size, told], differs({ jellyfin: ['100x67', false], peebee: ['600x400', true] }))
    const clear = await seen('Clear', 'fillWidth=150'); assert.match(clear.type, /^image\/png/); assert.match(clear.format, /a/)
    // The same one again, and then another picture in its place.
    const one = await get('Tall', 'fillWidth=150'), two = await get('Tall', 'fillWidth=150'); assert.ok(one.buf.equals(two.buf))
    ff('color=blue:size=600x600', '-frames:v', '1', at('Sized Tall (2001)', 'poster.jpg')); utimesSync(at('Sized Tall (2001)', 'poster.jpg'), new Date(), new Date(Date.now() + 5000))
    await scan(api, 'the new picture', async () => (await found()).find(i => i.Name.includes('Tall')).ImageTags.Primary !== all.find(i => i.Name.includes('Tall')).ImageTags.Primary)
    assert.equal((await seen('Tall', 'fillWidth=150')).size, '150x150')
  })
  test('DIFF-1183 a playlist that names a video anywhere on the disk', async () => {
    const root = join(tmp, 'decoys'), hidden = join(tmp, 'not-in-a-library.mp4'), at = n => { mkdirSync(join(root, n), { recursive: true }); return join(root, n, `${n}.mp4`) }
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', file('Red Tide (2019)'), '-map', '0:v', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+default_base_moof+global_sidx', hidden])
    // DASH, which names its parts by their paths.
    writeFileSync(at('Decoy (2010)'), `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT20S" minBufferTime="PT1S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><Period id="0" duration="PT20S"><AdaptationSet id="0" contentType="video" mimeType="video/mp4"><Representation id="0" bandwidth="100000" codecs="avc1.42c00c" width="320" height="180"><BaseURL>${hidden}</BaseURL></Representation></AdaptationSet></Period></MPD>`)
    copyFileSync(file('Blue Reef (2021)'), at('Honest (2011)'))
    // With pictures from the films themselves, which `addLibrary` turns off.
    assert.equal((await api.post('/Library/VirtualFolders?name=Decoys&collectionType=movies&refreshLibrary=false', { LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: root }], TypeOptions: [{ Type: 'Movie', MetadataFetchers: [], ImageFetchers: ['Screen Grabber'] }] } })).status, 204)
    try {
      const picture = async i => (await api.get(`/Items/${i.Id}/Images/Primary?maxWidth=100`, { anonymous: true })).status, find = async n => (await api.movies()).Items.find(i => plain(i.Name) === n)
      await scan(api, 'both, and a picture from the honest one', async () => await has('Honest') && await find('Decoy') && await picture(await find('Honest')) === 200)
      if (TARGET === 'jellyfin') await until('the picture', async () => await picture(await find('Decoy')) === 200)
      const decoy = await find('Decoy'), { MediaStreams } = await api.item(decoy.Id)
      assert.deepEqual([(decoy.RunTimeTicks ?? 0) > 0, MediaStreams.some(t => t.Type === 'Video'), await picture(decoy)], differs({ jellyfin: [true, true, 200], peebee: [false, false, 404] }))
    } finally { await api.del('/Library/VirtualFolders?name=Decoys') }
  })
})

// On a server of its own, because Jellyfin's never finishes its scan.
describe('moving in from Jellyfin', 60000, ({ test, after }) => {
  // Ours only, with a small database like the one that Jellyfin 12.4 leaves. `e2e/run.sh move` does it with the real one.
  const root = join(tmp, 'moving'), ours = TARGET === 'peebee', ids = { fin: 'A'.repeat(32), guppy: 'B'.repeat(32), nemo: 'C'.repeat(32), dory: 'D'.repeat(32), hank: 'F'.repeat(32) }, token = 'd'.repeat(32), dashed = i => i.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
  let proc, log, port = 0
  /// What Jellyfin leaves when it stops. `films` is what it calls the folder with the films.
  const oldFilm = i => dashed(String(i + 3).repeat(32))
  const leave = async (name, films, { password = true } = {}) => {
    const { DatabaseSync } = await import('node:sqlite'), { pbkdf2Sync } = await import('node:crypto'), d = join(root, name); mkdirSync(join(d, 'data'), { recursive: true }); mkdirSync(join(d, 'root/default/Films'), { recursive: true })
    writeFileSync(join(d, 'data/device.txt'), `\ufeff${'e'.repeat(32)}`); writeFileSync(join(d, 'root/default/Films/movies.collection'), ''); writeFileSync(join(d, 'root/default/Films/films.mblink'), films); writeFileSync(join(d, 'root/default/Films/options.xml'), '<LibraryOptions><EnableRealtimeMonitor>false</EnableRealtimeMonitor></LibraryOptions>')
    const db = new DatabaseSync(join(d, 'data/jellyfin.db')), hash = p => `$PBKDF2-SHA512$iterations=210000$${'0A'.repeat(16)}$${pbkdf2Sync(p, Buffer.from('0a'.repeat(16), 'hex'), 210000, 64, 'sha512').toString('hex').toUpperCase()}`, weak = p => `$PBKDF2$iterations=1000$${'0A'.repeat(16)}$${pbkdf2Sync(p, Buffer.from('0a'.repeat(16), 'hex'), 1000, 32, 'sha1').toString('hex').toUpperCase()}`
    db.exec(`CREATE TABLE "Users" ("Id" TEXT NOT NULL CONSTRAINT "PK_Users" PRIMARY KEY, "InternalId" INTEGER, "Username" TEXT, "Password" TEXT NULL, "AudioLanguagePreference" TEXT NULL, "SubtitleLanguagePreference" TEXT NULL, "SubtitleMode" INTEGER, "CastReceiverId" TEXT NULL, "PlayDefaultAudioTrack" INTEGER, "RememberAudioSelections" INTEGER, "RememberSubtitleSelections" INTEGER, "HidePlayedInLatest" INTEGER, "EnableNextEpisodeAutoPlay" INTEGER, "DisplayMissingEpisodes" INTEGER, "DisplayCollectionsView" INTEGER, "MaxParentalRatingScore" INTEGER NULL, "MaxParentalRatingSubScore" INTEGER NULL, "MaxActiveSessions" INTEGER, "SyncPlayAccess" INTEGER);
      CREATE TABLE "Permissions" ("Id" INTEGER PRIMARY KEY AUTOINCREMENT, "Kind" INTEGER, "UserId" TEXT, "Value" INTEGER); CREATE TABLE "Preferences" ("Id" INTEGER PRIMARY KEY AUTOINCREMENT, "Kind" INTEGER, "UserId" TEXT, "Value" TEXT); CREATE TABLE "AccessSchedules" ("Id" INTEGER PRIMARY KEY, "UserId" TEXT, "DayOfWeek" INTEGER, "StartHour" REAL, "EndHour" REAL);
      CREATE TABLE "Devices" ("Id" INTEGER PRIMARY KEY, "UserId" TEXT, "AccessToken" TEXT, "AppName" TEXT, "AppVersion" TEXT, "DeviceName" TEXT, "DeviceId" TEXT, "DateLastActivity" TEXT); CREATE TABLE "Peoples" ("Id" TEXT PRIMARY KEY, "Name" TEXT); CREATE INDEX "IX_Peoples_NameLower" ON "Peoples" (lower("Name"));
      CREATE TABLE "BaseItems" ("Id" TEXT PRIMARY KEY, "Path" TEXT NULL, "Type" TEXT, "Name" TEXT NULL, "InheritedParentalRatingValue" INTEGER NULL, "InheritedParentalRatingSubValue" INTEGER NULL, "Tags" TEXT NULL, "Data" TEXT NULL, "DateCreated" TEXT NULL); CREATE TABLE "LinkedChildren" ("ParentId" TEXT, "SortOrder" INTEGER, "ChildId" TEXT, "ChildType" INTEGER); CREATE TABLE "UserData" ("ItemId" TEXT, "UserId" TEXT, "CustomDataKey" TEXT, "IsFavorite" INTEGER, "LastPlayedDate" TEXT NULL, "PlayCount" INTEGER, "PlaybackPositionTicks" INTEGER, "Played" INTEGER, PRIMARY KEY ("ItemId", "UserId", "CustomDataKey"));`)
    db.exec(`ALTER TABLE BaseItems ADD COLUMN Overview TEXT;
      ALTER TABLE BaseItems ADD COLUMN Genres TEXT;
      ${['ForcedSortName TEXT', 'ProductionYear INTEGER', 'Studios TEXT', 'OriginalTitle TEXT', 'Tagline TEXT', 'OfficialRating TEXT', 'PremiereDate TEXT', 'CommunityRating REAL', 'CriticRating REAL', 'PrimaryVersionId TEXT'].map(c => `ALTER TABLE BaseItems ADD COLUMN ${c};`).join(' ')}
      CREATE TABLE BaseItemProviders(ItemId TEXT, ProviderId TEXT, ProviderValue TEXT);
      ALTER TABLE Peoples ADD COLUMN PersonType TEXT;
      CREATE TABLE PeopleBaseItemMap(ItemId TEXT, PeopleId TEXT, Role TEXT, ListOrder INTEGER, SortOrder INTEGER);
      CREATE TABLE BaseItemImageInfos(ItemId TEXT, ImageType INTEGER, Path TEXT);`)
    const add = (t, ...values) => {
      if (t === 'BaseItems') values.push(...Array(12).fill(null))
      if (t === 'Peoples') values.push(null)
      db.prepare(`INSERT INTO "${t}" VALUES (${values.map(() => '?').join()})`).run(...values)
    }
    let n = 0
    for (const [name, id] of Object.entries(ids)) { add('Users', dashed(id), ++n, name, password ? (name === 'fin' ? weak : hash)(`${name}-Pass`) : null, null, name === 'guppy' ? 'fre' : null, name === 'guppy' ? 1 : 0, null, 1, 1, 1, 1, 1, 0, 0, name === 'nemo' ? 10 : null, null, name === 'dory' ? 3 : 0, name === 'dory' ? 1 : 0); add('Permissions', null, 0, dashed(id), name === 'fin' ? 1 : 0); add('Permissions', null, 16, dashed(id), name === 'dory' ? 0 : 1) }
    // 5 is managing live TV, which nobody may unless told so. 4 is coming from outside.
    for (const u of Object.values(ids)) { add('Permissions', null, 5, dashed(u), 0); add('Permissions', null, 4, dashed(u), u === ids.dory ? 0 : 1) }
    add('Permissions', null, 10, dashed(ids.nemo), 1); add('Permissions', null, 10, dashed(ids.dory), 0); add('Preferences', null, 6, dashed(ids.dory), dashed('9'.repeat(32)));
    add('Permissions', null, 18, dashed(ids.guppy), 1); add('Permissions', null, 18, dashed(ids.dory), 0); add('Permissions', null, 2, dashed(ids.hank), 1); add('Permissions', null, 11, dashed(ids.dory), 0); add('Preferences', null, 5, dashed(ids.dory), dashed('9'.repeat(32))); add('Preferences', null, 0, dashed(ids.dory), 'scary, sad'); add('Permissions', null, 14, dashed(ids.dory), 0); add('Preferences', null, 3, dashed(ids.dory), 'dory,tablet'); add('AccessSchedules', 1, dashed(ids.dory), 7, 0, 24)
    add('BaseItems', dashed('9'.repeat(32)), '/config/root/default/Films', 'x.CollectionFolder', 'Films', null, null, null, null, null)
    add('Devices', 1, dashed(ids.guppy), token, 'tv', '1', 'TV', 'tv', '2026-12-01 10:00:00'); add('Peoples', 'x', 'Somebody'); for (const [id, type, name, data, ...films] of [['7', 'x.Playlist', 'Evening', { OwnerUserId: ids.guppy.toLowerCase(), OpenAccess: false, Shares: [{ UserId: ids.nemo.toLowerCase(), CanEdit: true }] }, 2, 0, 1, 0], ['8', 'x.BoxSet', 'Numbers', {}, 0, 1]]) { add('BaseItems', dashed(id.repeat(32)), `%AppDataPath%/${name}`, type, name, null, null, null, JSON.stringify(data), '2026-10-05 20:15:00.1'); films.forEach((f, i) => add('LinkedChildren', dashed(id.repeat(32)), i, oldFilm(f), 0)) }
    for (const [i, u] of ['nemo', 'hank'].entries()) add('Devices', i + 2, dashed(ids[u]), `${i + 1}`.repeat(32), 'tv', '1', 'TV', u, '2026-12-01 10:00:00')
    // Some have several rows for one film.
    for (const [i, f] of ['One (2001)', 'Two (2002)', 'Late (2003)'].entries()) { add('BaseItems', oldFilm(i), `${films}/${f}/${f}.mp4`, 'x.Movie', f, i === 1 ? 17 : null, i === 1 ? 0 : null, i ? 'Sad|sea' : '', null, null); for (const u of ['guppy', 'nemo']) for (const key of ['a', 'b']) add('UserData', oldFilm(i), dashed(ids[u]), key, i === 1 ? 1 : 0, '2026-11-05 20:15:00.1234567', key === 'a' ? 0 : 3, 0, i !== 1 && key === 'b' ? 1 : 0) }
    db.exec('ANALYZE'); db.close(); return d
  }
  const start = async (data, ...more) => {
    await stop(); port ||= await freePort(); log = ''; proc = spawn(process.env.PEEBEE ?? join(import.meta.dirname, '../build/peebee'), ['--data', join(root, data), '--port', `${port}`, ...more], { stdio: ['ignore', 'ignore', 'pipe'] }); proc.stderr.on('data', d => { log += d })
    const gone = new Promise(r => proc.on('exit', r)); await Promise.race([gone, until('the server', async () => (await fetch(`http://127.0.0.1:${port}/System/Ping`)).ok, 15000)]); return proc.exitCode
  }
  const stop = async () => { if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.on('exit', r)); proc.kill(); await gone } }
  after(stop)
  const film = (to, name) => { mkdirSync(join(to, name), { recursive: true }); copyFileSync(file('Red Tide (2019)'), join(to, name, `${name}.mp4`)) }
  test('MOVE-1 MOVE-2 MOVE-3 MOVE-1070 MOVE-5310 LIMIT-6 DIFF-1070 users, limits, sign-ins, passwords and what was watched', async () => {
    if (!ours) return
    const films = join(root, 'films'); film(films, 'One (2001)'); film(films, 'Two (2002)')
    // In Jellyfin's container the folder had another name.
    const old = await leave('jellyfin', '/media/films'); assert.equal(await start('new', '--jellyfin', old, '--folder', `/media=${root}`), null, log)
    const tv = new Api(`http://127.0.0.1:${port}`, 'tv', token, ids.guppy.toLowerCase()), state = async n => (await tv.movies()).Items.find(i => plain(i.Name) === n)?.UserData; assert.equal((await tv.get('/System/Info/Public')).json.Id, 'e'.repeat(32))
    const me = (await tv.get('/Users/Me')).json; assert.deepEqual([me.Name, me.Id, me.Policy.IsAdministrator, me.Configuration.SubtitleMode, me.Configuration.SubtitleLanguagePreference], ['guppy', ids.guppy.toLowerCase(), false, 'Always', 'fre'])
    await until('the films', async () => /have not been found/.test(log)); const one = await state('One'), two = await state('Two'); assert.deepEqual([one.Played, one.PlayCount, one.LastPlayedDate.slice(0, 19), two.Played, two.IsFavorite], [true, 3, '2026-11-05T20:15:00', false, true])
    const enter = (n, p) => new Api(tv.url, `in-${n}`).signIn(n, p).then(r => r.status); assert.deepEqual([await enter('guppy', 'guppy-Pass'), await enter('nemo', 'nemo-Pass'), await enter('hank', 'hank-Pass')], [200, 200, 403])
    // Fin, the administrator, hasn't changed the password since a Jellyfin of long ago.
    const kept = async () => { const { DatabaseSync } = await import('node:sqlite'), db = new DatabaseSync(join(root, 'new/peebee.db'), { readOnly: true }); try { return db.prepare("SELECT hash FROM users WHERE name = 'fin'").get().hash } finally { db.close() } }
    assert.match(await kept(), /^sha1-1000\./); assert.deepEqual([await enter('fin', 'fin-pass'), await enter('fin', 'fin-Pass')], [401, 200]); await until('it to be kept better', async () => /^210000\./.test(await kept()), 5000); assert.deepEqual([await enter('fin', 'fin-pass'), await enter('fin', 'fin-Pass')], [401, 200])
    // Nemo may see up to 10. Two is 17, and One has no rating. Dory may see nothing sad.
    const sees = async who => (await who.movies()).Items.map(i => plain(i.Name)), nemo = new Api(tv.url, 'nemo', '1'.repeat(32), ids.nemo.toLowerCase()), dory = await new Api(tv.url, 'dory').as('dory', 'dory', 'dory-Pass'), hidden = (await tv.movie('Two')).Id
    assert.deepEqual([await sees(nemo), await sees(dory), await sees(tv)], [['One'], ['One'], ['One', 'Two']]); assert.equal((await nemo.get(`/Videos/${hidden}/stream?static=true`)).status, 404); assert.equal((await new Api(tv.url, 'hank', '2'.repeat(32)).get('/Users/Me')).status, 401)
    // A Continue Watching card kept by Jellyfin Web still names the film by its old ID.
    const oldTwo = oldFilm(1).replaceAll('-', '')
    assert.equal((await tv.item(oldTwo)).Id, hidden)
    assert.equal((await tv.get(`/Users/${tv.userId}/Items/${oldTwo}`)).json.Id, hidden)
    assert.deepEqual((await tv.get(`/Items/${oldTwo}/Ancestors`)).json, (await tv.get(`/Items/${hidden}/Ancestors`)).json)
    for (const suffix of ['', '/Ancestors']) assert.equal((await nemo.get(`/Items/${oldTwo}${suffix}`)).status, 404)
    assert.equal((await tv.anon().get(`/Items/${oldTwo}`)).status, 401)
    assert.equal((await tv.anon().get(`/Items/${oldTwo}/Images/Primary`)).status, 404)
    assert.equal((await tv.get(`/Items/${oldFilm(2)}`)).status, 404)
    // Who may delete films.
    const deletes = async who => { const p = (await who.get('/Users/Me')).json.Policy; return [p.EnableContentDeletion, p.EnableContentDeletionFromFolders.length] }; assert.deepEqual([await deletes(tv), await deletes(nemo), await deletes(dory)], [[false, 0], [true, 0], [false, 1]])
    const p = (await dory.get('/Users/Me')).json.Policy; assert.deepEqual([p.EnableAllFolders, p.EnabledFolders.length, p.BlockedTags, p.EnableContentDownloading, p.MaxActiveSessions, p.EnabledDevices, p.EnableAllDevices, (await new Api(tv.url, 'phone').signIn('dory', 'dory-Pass')).status, p.SyncPlayAccess, p.AccessSchedules], [false, 1, ['scary', 'sad'], false, 3, ['dory', 'tablet'], false, 403, 'JoinGroups', [{ DayOfWeek: 'Everyday', StartHour: 0, EndHour: 24 }]])
    const lists = async who => (await who.items('recursive=true&includeItemTypes=Playlist,BoxSet')).Items.map(i => i.Name), inside = async (who, id = '7') => names((await who.get(`/Playlists/${id.repeat(32)}/Items`)).json)
    assert.doesNotMatch(log, /stay behind/); assert.deepEqual([await lists(tv), await inside(tv), await inside(nemo), await lists(nemo), (await lists(dory)).includes('Evening')], [['Evening', 'Numbers'], ['One', 'Two', 'One'], ['One', 'One'], ['Evening', 'Numbers'], false]); assert.deepEqual([(await tv.get(`/Playlists/${'7'.repeat(32)}/Users`)).json, names((await tv.get(`/Items?parentId=${'8'.repeat(32)}&sortBy=SortName`)).json)], [[{ UserId: ids.nemo.toLowerCase(), CanEdit: true }], ['One', 'Two']])
    for (const [right, want] of [['EnableRemoteAccess', [true, false]], ['EnableRemoteControlOfOtherUsers', [true, false]]]) assert.deepEqual([(await tv.get('/Users/Me')).json.Policy[right], (await dory.get('/Users/Me')).json.Policy[right]], want, right); assert.match(log, /Late \(2003\)/)
    // It is a day later, and somebody has mounted the other drive.
    film(films, 'Late (2003)'); const fin = await new Api(tv.url, 'fin').as('fin', 'fin', 'fin-Pass'); await scan(fin, 'the late one', async () => (await state('Late'))?.Played === true); assert.deepEqual(await inside(tv), ['Late', 'One', 'Two', 'One'])
    // A film that Jellyfin never saw has no rating, so it is shown.
    film(films, 'Newer (2024)'); await scan(fin, 'a newer one', async () => (await sees(tv)).includes('Newer')); assert.deepEqual([await sees(nemo), await sees(dory)], [['Late', 'Newer', 'One'], ['Newer', 'One']])
    await tv.watched((await tv.movie('One')).Id, false); await stop(); assert.equal(await start('new', '--jellyfin', old), null); assert.match(log, /set up already/); assert.deepEqual([(await state('One')).Played, (await state('Late')).Played], [false, true])
    assert.equal((await tv.item(oldTwo)).Id, hidden)
    assert.equal((await tv.item(oldFilm(2))).Id, (await tv.movie('Late')).Id)
    await stop()
  })
  test('MOVE-2 the server ends while it moves in', async () => {
    if (!ours) return
    // It ends as soon as it has moved in, before its first scan does.
    const films = join(root, 'cut-films'); film(films, 'One (2001)'); await stop(); log = ''; const begun = start('cut', '--jellyfin', await leave('cut-jellyfin', films)); while (!/moved in/.test(log)) await new Promise(r => setImmediate(r))
    proc.kill('SIGKILL'); await begun; const said = log, missing = /have not been found/
    await start('cut'); await until('what is missing', async () => missing.test(said + log), 5000); await start('cut'); await sleep(500); assert.doesNotMatch(log, missing) // sleep: long enough for a scan
    // This is what is left if it ends when the films are saved, and what was watched isn't theirs yet. No later scan finds anything new.
    await stop(); const { DatabaseSync } = await import('node:sqlite'), db = new DatabaseSync(join(root, 'cut/peebee.db')); assert.equal(db.prepare('SELECT count(*) n FROM items').get().n, 1)
    db.exec('DELETE FROM watches'); db.prepare('INSERT INTO awaited(user, path, played, position, plays, favourite, last) VALUES(?, ?, 1, 0, 3, 0, 0)').run(ids.guppy.toLowerCase(), join(films, 'One (2001)/One (2001).mp4')); db.close()
    await start('cut'); const tv = new Api(`http://127.0.0.1:${port}`, 'tv', token, ids.guppy.toLowerCase()); await until('what was watched', async () => (await tv.movies()).Items[0].UserData.Played, 3000)
  })
  test('MOVE-5 the port that Jellyfin had', async () => {
    if (!ours) return
    // Both ran side by side at first. If something else has 8096 on this computer, there is nothing to see.
    const { createServer } = await import('node:http'), there = createServer((_, r) => r.end()), free = await new Promise(r => { there.on('error', () => r(false)); there.listen(8096, '127.0.0.1', () => r(true)) }); if (!free) return
    const port = async (...more) => { await stop(); let said = ''; proc = spawn(process.env.PEEBEE ?? join(import.meta.dirname, '../build/peebee'), ['--data', join(root, 'beside'), ...more], { stdio: ['ignore', 'ignore', 'pipe'] }); proc.stderr.on('data', d => { said += d }); const at = () => +/http:\/\/localhost:(\d+)\n/.exec(said)?.[1]; await until('the port', at, 10000); return at() }
    const films = join(root, 'films'); mkdirSync(films, { recursive: true }); const old = await leave('beside-old', films), before = await port(); assert.notEqual(before, 8096)
    await new Promise(r => { there.close(r); there.closeAllConnections() }); assert.equal(await port(), before, 'it keeps its own')
    assert.equal(await port('--jellyfin', old), 8096); assert.equal(await port(), 8096); await stop()
  })
  test('MOVE-4 what can go wrong is said, and nothing is begun', async () => {
    if (!ours) return
    const tried = async (...o) => { const code = await start(`try-${Math.random()}`, ...o); await stop(); return [code, log] }, films = join(root, 'films'); mkdirSync(films, { recursive: true })
    for (const [options, said] of [[['--jellyfin', root], /no data\/jellyfin\.db/], [['--jellyfin', await leave('elsewhere', '/media/films')], /isn't here.*--folder \/media=/], [['--jellyfin', await leave('nobody', films, { password: false })], /none of Jellyfin's administrators/]]) { const [code, text] = await tried(...options); assert.equal(code, 1, text); assert.match(text, said) }
    const busy = await leave('busy', films); writeFileSync(join(busy, 'data/jellyfin.db-wal'), 'x'); const [code, text] = await tried('--jellyfin', busy); assert.equal(code, 1); assert.match(text, /still running/)
    for (const d of readdirSync(root).filter(d => d.startsWith('try-'))) assert.deepEqual(readdirSync(join(root, d)).filter(f => /copy/.test(f)), [])
  })
  test('MOVE-780 Jellyfin metadata follows a remapped film across a restart', { skip: TARGET !== 'peebee' }, async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const films = join(root, 'moved films'), old = await leave('details', '/media/films')
    // The library and item paths can have different spellings for the same folder.
    writeFileSync(join(old, 'root/default/Films/films.mblink'), '/media/films/./')
    const id = 'e'.repeat(32), folder = join(old, 'metadata/library/ee', id)
    mkdirSync(folder, { recursive: true })
    const poster = readFileSync(join(MEDIA, 'movies/Red Tide (2019)/poster.jpg'))
    writeFileSync(join(folder, 'poster.jpg'), poster)
    const db = new DatabaseSync(join(old, 'data/jellyfin.db'))
    const previous = db.prepare('SELECT Id FROM BaseItems WHERE Name = ?').get('Late (2003)').Id
    db.prepare('UPDATE BaseItems SET Id=?, Overview=?, Genres=? WHERE Id=?').run(dashed(id), 'A long way home.', 'Sea|Drama', previous)
    // It has been looked up, and has a second version, whose row only has the name of the file. That is the one we play.
    db.prepare("UPDATE BaseItems SET Name='Zu spät', OriginalTitle='Late', ForcedSortName='late 2', ProductionYear=2004, Studios='Bay|Sea', Tagline='Run.', OfficialRating='PG-13', PremiereDate='2004-03-04 00:00:00', CommunityRating=7.400000095367432, Path='/media/films/Late (2003)/Late (2003) - 4K.mp4' WHERE Id=?").run(dashed(id))
    db.prepare("INSERT INTO BaseItemProviders VALUES (?, 'Tmdb', '55')").run(dashed(id))
    db.prepare("INSERT INTO BaseItems(Id, Path, Type, Name, PrimaryVersionId) VALUES (?, '/media/films/Late (2003)/Late (2003).mp4', 'x.Movie', 'Late', ?)").run(dashed('a1'.repeat(16)), dashed(id))
    db.prepare('UPDATE UserData SET ItemId=? WHERE ItemId=?').run(dashed(id), previous)
    db.prepare('UPDATE LinkedChildren SET ChildId=? WHERE ChildId=?').run(dashed(id), previous)
    db.exec("INSERT INTO Peoples VALUES ('p', 'Faye Vale', 'Actor'), ('d', 'Rio Vale', 'Director')")
    db.prepare("INSERT INTO PeopleBaseItemMap VALUES (?, 'd', '', 1, NULL), (?, 'p', 'Mate', 0, 1)").run(dashed(id), dashed(id))
    db.prepare('INSERT INTO BaseItemImageInfos VALUES (?, 0, ?)').run(dashed(id), `%MetadataPath%/library/ee/${id}/poster.jpg`)
    db.close()
    film(films, 'One (2001)')
    assert.equal(await start('catalogue', '--jellyfin', old, '--folder', `/media/films=${films}`), null, log)
    await until('the first scan', () => /have not been found/.test(log))
    await stop()
    assert.deepEqual(readFileSync(join(folder, 'poster.jpg')), poster)
    renameSync(old, old + '-offline')
    film(films, 'Late (2003)')
    copyFileSync(join(films, 'Late (2003)/Late (2003).mp4'), join(films, 'Late (2003)/Late (2003) - 4K.mp4'))
    const tv = new Api(`http://127.0.0.1:${port}`, 'tv', token, ids.guppy.toLowerCase())
    for (let run = 0; run < 2; run++) {
      assert.equal(await start('catalogue'), null, log)
      const movie = await until('the late film', async () => (await tv.movies()).Items.find(i => i.Name === 'Zu spät'), 10000)
      const info = await tv.item(movie.Id)
      assert.equal(info.Overview, 'A long way home.')
      assert.deepEqual(info.Genres, ['Sea', 'Drama'])
      assert.deepEqual([info.OriginalTitle, info.SortName, info.ProductionYear, info.Studios.map(s => s.Name), info.Taglines, info.OfficialRating, info.PremiereDate, info.CommunityRating, info.ProviderIds], ['Late', 'late 0000000002', 2004, ['Bay', 'Sea'], ['Run.'], 'PG-13', '2004-03-04T00:00:00Z', 7.4, { Tmdb: '55' }])
      assert.ok(await tv.movie('One'), 'the name of a file is no better than ours')
      assert.equal(info.MediaSources.length, 2); assert.equal((await tv.items('recursive=true&searchTerm=zu sp')).Items.length, 1)
      assert.deepEqual(info.People.map(p => [p.Name, p.Type, p.Role]), [['Faye Vale', 'Actor', 'Mate'], ['Rio Vale', 'Director', '']])
      assert.deepEqual((await tv.get(`/Items/${movie.Id}/Images/Primary`)).buf, poster)
      await stop()
    }
  })
})

describe('updating', 60000, ({ test, before, after }) => {
  const ours = TARGET === 'peebee', dirs = [], data = () => { const d = mkdtempSync(join(tmpdir(), 'update-')); dirs.push(d); return d }
  let s, a, film, db, tables
  /// A server on the data in `dir`, with the sign-in from before.
  const open = async dir => { const n = new Server(); n.dir = dir; n.port = await freePort(); n.url = `http://127.0.0.1:${n.port}`; await n.start(); return [n, new Api(n.url, 'e2e-update', a.token, a.userId)] }
  const copies = dir => existsSync(join(dir, 'copies')) ? readdirSync(join(dir, 'copies')).sort() : []
  before(async () => {
    if (!ours) return
    ;({ DatabaseSync: db } = await import('node:sqlite')); s = await Server.fresh(); await finishSetup(s.url); a = await new Api(s.url).as('e2e-update')
    const films = data(); mkdirSync(join(films, 'One (2001)')); copyFileSync(file('Red Tide (2019)'), join(films, 'One (2001)/One (2001).mp4')); await addLibrary(a, 'Films', 'movies', films)
    await scan(a, 'the film', async () => (await a.movies()).Items.length === 1); film = (await a.movie('One')).Id; await a.watched(film); await a.post('/Users/New', { Name: 'guppy', Password: 'guppy-Pass' }); await s.stop()
    const d = new db(join(s.dir, 'peebee.db')); tables = Object.fromEntries(d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => [name, (q => { q.setReadBigInts(true); return q.all() })(d.prepare(`SELECT * FROM "${name}"`))])); d.close()
  })
  after(async () => { await s?.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
  /// The same data, laid out as another version did.
  const lay = ({ shape, sql }) => {
    const dir = data(), d = new db(join(dir, 'peebee.db')); d.exec('BEGIN'); d.exec(sql); const has = d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name)
    for (const t of has) { const known = d.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map(c => c.name); for (const row of tables[t] ?? []) { if (t === 'settings' && ['layout', 'shape'].includes(row.name)) continue; const cols = Object.keys(row).filter(c => known.includes(c)); d.prepare(`INSERT INTO "${t}"(${cols}) VALUES(${cols.map(() => '?')})`).run(...cols.map(c => row[c])) } }
    if (shape) d.prepare("INSERT INTO settings VALUES('shape', ?)").run(shape)
    d.exec('COMMIT'); d.close(); return [dir, has]
  }
  test('UPDATE-1090 UPDATE-1091 from every older version', async () => {
    if (!ours) return
    const all = layouts(), last = now(); assert.ok(all.some(l => l.sql === last.sql && l.shape === last.shape), 'the database is laid out in a new way: run node e2e/layouts.mjs and commit the new file in e2e/layouts/ with it')
    const one = async l => {
      const [dir, has] = lay(l), [n, b] = await open(dir)
      try {
        assert.equal((await b.get('/Users/Me')).json.Policy.IsAdministrator, true); assert.deepEqual((await b.get('/Users')).json.map(u => u.Name).sort(), ['fin', 'guppy']); assert.deepEqual((await b.get('/UserViews')).json.Items.map(v => v.Name), ['Films'])
        await until('the film', async () => (await b.movies()).Items.length === 1, 20000); if (has.includes('watches')) assert.equal((await b.state(film)).Played, true)
        const [kept, ...more] = copies(dir); assert.match(kept, /^peebee-2[-\dT]+-update\.db$/); assert.deepEqual(more, []); assert.equal(statSync(join(dir, 'copies')).mode & 0o77, 0)
        const c = new db(join(dir, 'copies', kept)); assert.deepEqual(c.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(t => t.name).sort(), has.sort()); assert.equal(c.prepare('SELECT count(*) AS n FROM users').get().n, 2); c.close()
      } catch (e) { e.message = `laid out as in ${l.from}: ${e.message}`; throw e } finally { await n.stop() }
      return dir
    }
    const done = []; for (let i = 0; i < all.length; i += 4) done.push(...await Promise.all(all.slice(i, i + 4).map(one)))
    // Now it is laid out as this version does, so there is nothing to copy.
    const had = copies(done[0]), [n] = await open(done[0]); await n.stop(); assert.deepEqual(copies(done[0]), had)
  })
  test('UPDATE-1091 the last three copies, and none means no change', async () => {
    if (!ours) return
    const l = layouts()[1], [dir] = lay(l); mkdirSync(join(dir, 'copies')); for (const y of [2021, 2022, 2023, 2024]) for (const end of ['', '-wal']) writeFileSync(join(dir, 'copies', `peebee-${y}-01-01T00-00-00-update.db${end}`), 'x')
    const [n] = await open(dir); await n.stop(); const left = copies(dir).filter(f => f.endsWith('.db')); assert.deepEqual([left.length, left[0].slice(0, 11), left[1].slice(0, 11)], [3, 'peebee-2023', 'peebee-2024']); assert.equal(copies(dir).length, 5)
    // A file where the folder has to be.
    const [bad] = lay(l), inside = () => { const d = new db(join(bad, 'peebee.db')), all = d.prepare('SELECT name, sql FROM sqlite_master').all().concat(d.prepare('SELECT * FROM settings').all()); d.close(); return all }, was = inside(); writeFileSync(join(bad, 'copies'), 'x'); await assert.rejects(open(bad), /exited|did not answer/); assert.deepEqual(inside(), was)
  })
  test('UPDATE-1093 UPDATE-1094 UPDATE-1095 a damaged or lost database, and a copy put back', async () => {
    if (!ours) return
    const bin = process.env.PEEBEE ?? join(dirname(dirname(fileURLToPath(import.meta.url))), 'build/peebee'), run = async (dir, ...more) => { const r = spawnSync(bin, ['--data', dir, '--port', `${await freePort()}`, ...more], { encoding: 'utf8', timeout: 3000 }); return [r.status, r.stderr] }
    const [dir] = lay(layouts().at(-2)), [n] = await open(dir); await n.stop(); const at = join(dir, 'peebee.db'), good = readFileSync(at), kept = join(dir, 'copies', copies(dir)[0]), pages = good.length / 4096
    const spoil = f => { rmSync(`${at}-wal`, { force: true }); rmSync(`${at}-shm`, { force: true }); const b = Buffer.from(good); writeFileSync(at, f(b) ?? b) }
    for (const f of [b => { b.fill(0, 0, 100) }, b => b.subarray(0, (pages >> 1) * 4096), b => { b.fill(0x5a, 4096, 8192) }, b => { b.fill(0, b.length - 4096) }, () => Buffer.from('hello '.repeat(1000))]) {
      spoil(f); const [code, said] = await run(dir); assert.equal(code, 1, said); assert.match(said, /database in .* is damaged\. There is a copy from 2\d+-\d\d-\d\d, .*--restore /); assert.ok(said.includes(kept), said)
    }
    for (const [how, f] of [['empty', () => writeFileSync(at, '')], ['gone', () => rmSync(at)]]) { f(); const [code, said] = await run(dir); assert.equal(code, 1, said); assert.match(said, new RegExp(`is ${how}, but this server was set up before.*--restore `)) }
    // A file that is no copy changes nothing, and nor does one that isn't there.
    spoil(() => Buffer.from('broken')); for (const f of [file('Red Tide (2019)'), join(dir, 'nothing')]) { assert.equal((await run(dir, '--restore', f))[0], 1); assert.equal(readFileSync(at, 'utf8'), 'broken') }
    const [code, said] = await run(dir, '--restore', kept); assert.equal(code, 0, said); const aside = /which is now (\S+\.db)/.exec(said)[1]; assert.equal(readFileSync(aside, 'utf8'), 'broken'); assert.ok(existsSync(kept)); assert.equal(statSync(at).mode & 0o77, 0)
    const works = async d => { const [m, c] = await open(d); try { assert.equal((await c.get('/Users/Me')).status, 200); await until('the film', async () => (await c.movies()).Items.length === 1, 20000); assert.equal((await c.state(film)).Played, true) } finally { await m.stop() } }
    await works(dir); const other = join(data(), 'elsewhere'); assert.equal((await run(other, '--restore', kept))[0], 0); await works(other)
    // Without a copy it says that too, and a new folder is still a new server.
    rmSync(join(dir, 'copies'), { recursive: true }); rmSync(at); assert.match((await run(dir))[1], /is gone, but .*There is no copy/); const fresh = data(), [m, c] = await open(fresh); assert.equal((await c.get('/System/Info/Public')).json.StartupWizardCompleted, false)
    // Setting it up is enough.
    await finishSetup(m.url); await m.stop(); for (const e of ['', '-wal', '-shm']) rmSync(join(fresh, `peebee.db${e}`), { force: true }); assert.match((await run(fresh))[1], /is gone, but this server was set up/)
  })
  test('UPDATE-1096 UPDATE-1097 IMG-767 a copy a day while it runs', async () => {
    if (!ours) return
    const [dir] = lay(layouts().at(-1)), at = join(dir, 'peebee.db'), c = join(dir, 'copies'), [first] = await open(dir); await first.stop()
    // The one from before the update is from today too.
    for (const f of copies(dir)) rmSync(join(c, f)); const day = n => { const d = new Date(Date.now() - n * 86400e3), f = join(c, `peebee-${d.toISOString().slice(0, 19).replace(/:/g, '-')}.db`); writeFileSync(f, 'x'); utimesSync(f, d, d); return f }
    for (let n = 2; n < 10; n++) day(n)
    const today = () => copies(dir).filter(f => f.endsWith('.db') && !f.includes('update') && statSync(join(c, f)).size > 1), go = async f => { const [m, b] = await open(dir); try { await f(b, m) } finally { await m.stop() } }
    // What was made of a film that is gone, and of the one that is there.
    const made_of = [NOWHERE, film.replace(/-/g, '')].map(id => ['pictures', 'previews'].map(d => join(dir, d, id))); for (const p of made_of.flat()) { mkdirSync(p, { recursive: true }); writeFileSync(join(p, 'x.jpg'), 'x') }
    await go(async b => {
      // People are served all the while.
      let slow = 0, over = false; const calls = (async () => { while (!over) { const s = performance.now(); assert.equal((await b.get('/Users/Me')).status, 200); slow = Math.max(slow, performance.now() - s) } })()
      await until('the copy', () => today().length === 1, 8000); over = true; await calls; assert.ok(slow < 1000, `${slow} ms`)
      await until('the pictures to go', () => !made_of[0].some(existsSync), 3000); assert.ok(made_of[1].every(existsSync))
    })
    assert.equal(copies(dir).filter(f => !f.includes('update')).length, 7); assert.equal(copies(dir).some(f => f.includes('unfinished')), false); const [made] = today(), d = new db(join(c, made)); assert.equal(d.prepare('SELECT count(*) AS n FROM users').get().n, 2); d.close()
    // It is from today, so the next start makes none.
    await go(() => sleep(1500)); assert.deepEqual(today(), [made])
  })
  test('UPDATE-1097 damage that nobody noticed does not drive the good copies out', async () => {
    if (!ours) return
    const [dir] = lay(layouts().at(-1)), at = join(dir, 'peebee.db'), c = join(dir, 'copies'), [first] = await open(dir); await first.stop(); const had = copies(dir), old = new Date(Date.now() - 2 * 86400e3); for (const f of had) utimesSync(join(c, f), old, old)
    const [m, b] = await open(dir)
    try {
      // The server answers from memory.
      const f = openSync(at, 'r+'); writeSync(f, Buffer.alloc(8192, 0x5a), 0, 8192, 4096); closeSync(f); await until('word of it', () => /no copy of the database for today: .* is damaged on the disk.*There is a copy from .*--restore/.test(m.log), 5000)
      assert.deepEqual(copies(dir), had); assert.equal((await b.get('/Users/Me')).status, 200)
    } finally { await m.stop() }
  })
  test('UPDATE-1092 back to how it was', async () => {
    if (!ours) return
    // As docs/updating.md says. Real older versions were tried by hand.
    const [dir] = lay(layouts().at(-2)), [n, b] = await open(dir); await b.watched(film, false); await n.stop(); const [kept] = copies(dir)
    for (const end of ['', '-wal', '-shm']) rmSync(join(dir, `peebee.db${end}`), { force: true }); for (const end of ['', '-wal']) if (existsSync(join(dir, 'copies', kept + end))) copyFileSync(join(dir, 'copies', kept + end), join(dir, `peebee.db${end}`))
    const [m, c] = await open(dir); try { await until('the film', async () => (await c.movies()).Items.length === 1, 20000); assert.equal((await c.state(film)).Played, true) } finally { await m.stop() }
  })
})

describe('links that lead back', 180000, ({ test }) => {
  test('DIFF-24 a link to a folder that it is in', async () => {
    const { server: own, admin } = await readyServer(), dir = join(tmp, 'round'), add = n => { mkdirSync(join(dir, n), { recursive: true }); copyFileSync(file('A Green Sea (2005)'), join(dir, n, 'x.mp4')) }
    try {
      add('Set/Round One (2001)'); add('Round Two (2002)'); symlinkSync('..', join(dir, 'Set/back'))
      const found = async () => names(await admin.movies()).filter(n => /^Round/.test(n))
      assert.equal((await addLibrary(admin, 'Round', 'movies', dir)).status, 204); await admin.post('/Library/Refresh')
      const wait = async n => {
        if (TARGET !== 'jellyfin') return until(n, async () => (await found()).includes(n))
        // sleep: check that the scan is still stuck after ten seconds. Any film can come first.
        await sleep(10000)
        assert.equal((await admin.get('/ScheduledTasks')).json.find(t => t.Key === 'RefreshLibrary')?.State, 'Running')
        assert.equal((await found()).length, 1)
      }
      await wait('Round Two'); add('Round Three (2003)'); await admin.post('/Library/Refresh'); await wait('Round Three')
      if (TARGET !== 'jellyfin') assert.deepEqual(await found(), ['Round One', 'Round Three', 'Round Two'])
    } finally { await own.close() }
  })
})

describe('plugins', 60000, ({ test, before, after }) => {
  let own, a, kid, web, at, asked = []; const said = () => asked.filter(x => x.path === '/').map(x => x.body).filter(Boolean)
  const put = (name, toml, lua, kept) => { const d = join(own.dir, 'plugins', name); mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'plugin.toml'), toml); writeFileSync(join(d, 'main.lua'), lua); if (kept) writeFileSync(`${d}.json`, JSON.stringify(kept)) }
  const list = async () => (await a.get('/Plugins')).json, one = async name => (await list()).find(p => p.Name === name)
  const turn = async (name, how) => { const p = await one(name); return (await a.post(`/Plugins/${p.Id}/${p.Version}/${how}`)).status }
  /// Lets somebody watch a film to its end.
  const watched = async (who, title = 'Red Tide') => { const f = await a.movie(title); await who.watched(f.Id, false); await who.report('', f.Id, 0); await who.report('/Stopped', f.Id, f.RunTimeTicks / 1e7) }
  const head = (name, more) => `name = "${name}"\nversion = "1.0"\napi = 1\n${more}`
  before(async () => {
    if (TARGET !== 'peebee') return
    web = createHttp((q, r) => { let body = ''; q.on('data', d => { body += d }); q.on('end', () => { asked.push({ method: q.method, path: q.url, headers: q.headers, body }); if (q.url === '/away') { r.writeHead(302, { Location: `http://127.0.0.1:${at}/secret` }); return r.end() } if (q.url === '/slow') return; r.end(q.url === '/huge' ? 'x'.repeat(3e6) : q.url === '/deep' ? '['.repeat(5e5) : q.url === '/wide' ? `[${'[],'.repeat(3e5)}1]` : '{"ok":true,"list":[1,2,3]}') }) })
    await new Promise(ok => web.listen(0, '127.0.0.1', ok)); at = web.address().port; ({ server: own, admin: a } = await readyServer())
    await a.post('/Users/New', { Name: 'kid', Password: 'kid-kid-kid' }); kid = await new Api(own.url).as('kids-tv', 'kid', 'kid-kid-kid')
  })
  after(async () => { await own?.close(); web?.closeAllConnections(); web?.close() })

  test('PLUG-1 the list, as Jellyfin gives its own', async () => {
    if (TARGET === 'peebee') put('tell-me', head('Tell me', ''), ''); else await signedIn()
    const l = (await (a ?? api).get('/Plugins')).json; assert.ok(l.length); for (const p of l) assert.deepEqual(Object.keys(p).sort(), ['CanUninstall', 'ConfigurationFileName', 'Description', 'HasImage', 'Id', 'Name', 'Status', 'Version'])
  })
  test('PLUG-1 PLUG-2 PLUG-5 PLUG-7 DIFF-1290 a message when a film is finished', { skip: TARGET !== 'peebee' }, async () => {
    const example = fileURLToPath(new URL('../docs/plugins/tell-me', import.meta.url)), read = f => readFileSync(join(example, f), 'utf8')
    put('tell-me', read('plugin.toml').replace('"ntfy.sh"', `"127.0.0.1:${at}"`), read('main.lua').replace('https://ntfy.sh', `http://127.0.0.1:${at}`), { enabled: false, home: [`127.0.0.1:${at}`] })
    let p = await one('Tell me'); assert.deepEqual([p.Status, p.CanUninstall, p.HasImage, p.Version], ['Disabled', true, false, '1.0']); assert.match(p.Description, /hears who watches what.*talks to 127\.0\.0\.1/)
    for (const [m, path] of [['GET', '/Plugins'], ['GET', `/Plugins/${p.Id}/Configuration`], ['POST', `/Plugins/${p.Id}/1.0/Enable`], ['DELETE', `/Plugins/${p.Id}`]]) assert.equal((await kid.call(m, path)).status, 403, path)
    await watched(kid); writeFileSync(join(own.dir, 'plugins/tell-me/settings.json'), '{"enabled":true}'); await watched(kid); assert.equal(asked.length, 0, 'nobody agreed yet')
    assert.equal((await a.post(`/Plugins/${p.Id}/9.9/Enable`)).status, 404); assert.equal((await a.get(`/Plugins/${NOWHERE}/Configuration`)).status, 404); assert.equal(await turn('Tell me', 'Enable'), 204); assert.equal((await one('Tell me')).Status, 'Active')
    // What is secret is never shown again, and an empty one in its place changes nothing.
    assert.equal((await a.post(`/Plugins/${p.Id}/Configuration`, { topic: 'my "films"', token: 'very-secret', other: 1, quiet: 'no' })).status, 204); assert.deepEqual((await a.get(`/Plugins/${p.Id}/Configuration`)).json, { topic: 'my "films"', token: '' }); await a.post(`/Plugins/${p.Id}/Configuration`, { topic: 'films', token: '' })
    await watched(kid); await until('the message', () => asked.length > 0); await sleep(200) // sleep: a second one would come now
    assert.deepEqual(asked.map(x => [x.method, x.path, x.headers.authorization, x.body]), [['POST', '/films', 'Bearer very-secret', 'kid has watched Red Tide (2019)']]); assert.match(own.log, /plugin Tell me: told your phone about Red Tide/); assert.ok(!/very-secret|told films/.test(own.log))
    // A file that somebody damaged stays as it is, until it is right again.
    const kept = join(own.dir, 'plugins/tell-me.json'), was = readFileSync(kept, 'utf8'); writeFileSync(kept, was.slice(0, -9)); assert.deepEqual([(await a.post(`/Plugins/${p.Id}/Configuration`, { topic: 'x' })).status, (await a.get(`/Plugins/${p.Id}/Configuration`)).status, await turn('Tell me', 'Enable'), readFileSync(kept, 'utf8') === was.slice(0, -9)], [500, 500, 500, true]); writeFileSync(kept, was)
    // Off is off, and a file that changed counts from the next event on.
    assert.equal(await turn('Tell me', 'Disable'), 204); await watched(kid); assert.equal(await turn('Tell me', 'Enable'), 204); put('tell-me', readFileSync(join(own.dir, 'plugins/tell-me/plugin.toml'), 'utf8'), `function on.film_finished(e) web.post("http://127.0.0.1:${at}/new", { who = e.user.name, film = e.item, event = e.event }) end`)
    await watched(kid, 'Blue Reef'); await until('the new one', () => asked.some(x => x.path === '/new')); assert.equal(asked.length, 2); const got = JSON.parse(asked.at(-1).body); assert.deepEqual([got.who, plain(got.film.name), got.film.year, got.film.kind, got.event], ['kid', 'Blue Reef', 2021, 'Movie', 'film.finished']); assert.ok(!asked.at(-1).body.includes(MEDIA)); await turn('Tell me', 'Disable')
  })

  test('PLUG-3 PLUG-4 it does only what an administrator agreed to', { skip: TARGET !== 'peebee' }, async () => {
    asked = []; const home = { enabled: true, home: [`127.0.0.1:${at}`] }, wants = 'wants = ["film.finished"]\n'
    const tries = ['library.latest(1)', 'library.find("red")', 'web.get("http://127.0.0.1:1/x")', `web.get("http://localhost:${at}/x")`, `web.get("http://x@127.0.0.1:${at}/x")`, `web.get("http://127.0.0.1:${at}@evil.example/x")`, `web.get("http://evil.example/127.0.0.1:${at}")`, `web.get("file:///etc/passwd")`, `web.get("http://127.0.0.1:${at}\\\\@evil.example/")`, `web.get("http://127.0.0.1:${at}/x", { ["X-A"] = "1\\r\\nX-B: 2" })`, `web.get("http://127.0.0.1:${at}/x", { HOST = "other.example" })`, '_web()', 'io.open("/etc/passwd")', 'os.execute("id")', 'require("os")', 'loadstring("return 1")()', `web.get("http://127.0.0.1:${at}/huge")`]
    // Half of them at each event, because ten questions are the most.
    put('nosy', head('Nosy', `wants = ["film.started", "film.finished"]\nneeds = { read = ["watched"], web = ["127.0.0.1:${at}"] }`), `local function try(e, half)\n local out = {}\n for i, f in ipairs({${tries.map(t => `function() return ${t} end`).join(', ')}}) do if i % 2 == half then local ok, why = pcall(f) out[#out + 1] = i .. " " .. (ok and "WORKED" or tostring(why)) end end\n local r = web.get("http://127.0.0.1:${at}/away")\n web.post("http://127.0.0.1:${at}/report", { out = out, away = r.status, list = json.decode(web.get("http://127.0.0.1:${at}/j").body).list })\nend\nfunction on.film_started(e) try(e, 0) end\nfunction on.film_finished(e) try(e, 1) end`, home)
    // The same address, and nobody allowed it.
    put('homesick', head('Homesick', `${wants}needs = { read = ["watched"], web = ["127.0.0.1:${at}", "localhost:${at}"] }`), `function on.film_finished(e) for _, h in ipairs({ "127.0.0.1", "localhost" }) do local ok, why = pcall(web.get, "http://" .. h .. ":${at}/homesick") log(h .. " " .. tostring(ok)) end end`, { enabled: true })
    put('sly', head('Sly', `${wants}needs = { web = ["127.0.0.1:${at}"] }`), 'function on.film_finished(e) log("I heard it") end', home); put('old', 'name = "Old"\nversion = "1"\napi = 2', '', home); put('odd', 'name = "Odd', '', home)
    const states = Object.fromEntries((await list()).map(p => [p.Name, p])); assert.deepEqual(['Nosy', 'Homesick', 'Sly', 'Old', 'odd'].map(n => states[n]?.Status), ['Active', 'Active', 'NotSupported', 'NotSupported', 'NotSupported']); assert.match(states.Sly.Description, /doesn't say so/); assert.equal(await turn('Sly', 'Enable'), 400)
    await watched(kid); const told = () => asked.filter(x => x.path === '/report').map(x => JSON.parse(x.body)); await until('both reports', () => told().length === 2); const r = told()[1], out = told().flatMap(x => x.out)
    assert.equal(out.length, tries.length); assert.deepEqual(out.filter(o => /WORKED/.test(o)).map(o => tries[parseInt(o) - 1]), []); assert.equal(r.away, 302); assert.deepEqual(r.list, [1, 2, 3]); assert.ok(!asked.some(x => x.path === '/secret' || x.path === '/homesick' || x.headers['x-b']), asked.map(x => x.path).join()); assert.match(r.out[0], /may not read the library/)
    await until('the other', () => /plugin Homesick: localhost false/.test(own.log)); assert.match(own.log, /plugin Homesick: 127\.0\.0\.1 false/); assert.ok(!own.log.includes('I heard it'))
    // A new version that wants more has to be agreed to again.
    assert.equal(await turn('Nosy', 'Enable'), 204); asked = []; put('nosy', head('Nosy', `${wants}needs = { read = ["watched", "library"], web = ["127.0.0.1:${at}"] }`), `function on.film_finished(e) web.post("http://127.0.0.1:${at}/more", { latest = library.latest(3), found = library.find("tide"), same = library.item(e.item.id).name }) end`)
    assert.equal((await one('Nosy')).Status, 'Disabled'); await watched(kid); assert.equal(await turn('Nosy', 'Enable'), 204); await watched(kid); await until('the library', () => asked.length > 0); assert.equal(asked.length, 1); const more = JSON.parse(asked[0].body); assert.deepEqual([more.latest.length, more.found.map(f => plain(f.name)), plain(more.same)], [3, ['Red Tide'], 'Red Tide'])
    // The same if it was enabled by hand: what it wanted when that was seen is what was agreed to.
    const byHand = more => put('byhand', head('By hand', `${wants}needs = { read = ["watched"], web = ["127.0.0.1:${at}"${more}] }`), `function on.film_finished(e) web.post("http://127.0.0.1:${at}/hand", "x") end`), hand = () => asked.filter(x => x.path === '/hand').length
    byHand(''); writeFileSync(join(own.dir, 'plugins/byhand.json'), JSON.stringify(home)); asked = []; await watched(kid); await until('the one by hand', () => hand() === 1)
    byHand(', "evil.example"'); await watched(kid); await until('the others', () => asked.filter(x => x.path === '/more').length === 2); await sleep(200); assert.equal(hand(), 1); assert.equal((await one('By hand')).Status, 'Disabled') // sleep: it would ask now
    for (const n of ['Nosy', 'Homesick', 'By hand']) await turn(n, 'Disable')
  })

  test('PLUG-6 no table and no answer is too deep for it', { skip: TARGET !== 'peebee' }, async () => {
    const deep = 'local t = {} for i = 1, 1e5 do t = { t } end ', keys = 'local t = {} for i = 1, 150 do t = { [t] = 1 } end ', twice = 'local t = {1} for i = 1, 19 do t = { t, t } end ', round = 'local t = {} t[1] = t ', uses = { log: 'log(t)', encode: 'json.encode(t)', post: `web.post("http://127.0.0.1:${at}/", t)`, header: `web.get("http://127.0.0.1:${at}/", t)`, item: 'library.find(t)' }, all = { answer: `json.decode(web.get("http://127.0.0.1:${at}/deep").body)`, closed: 'json.decode(string.rep("[", 1e5) .. string.rep("]", 1e5))', objects: `json.decode(string.rep('{"a":', 1e5) .. "1" .. string.rep("}", 1e5))`, often: 'while true do library.find("zzz") end', wide: `json.decode(web.get("http://127.0.0.1:${at}/wide").body)` }
    for (const [k, f] of Object.entries(uses)) { all[`deep_${k}`] = deep + f; all[`round_${k}`] = round + f; all[`keys_${k}`] = keys + f; all[`twice_${k}`] = twice + f }
    for (const [name, lua] of Object.entries(all)) put(name, head(name, `wants = ["film.started"]\nneeds = { read = ["watched", "library"], web = ["127.0.0.1:${at}"] }`), `function on.film_started(e) ${lua} log("came through") end`, { enabled: true, home: [`127.0.0.1:${at}`] })
    await list(); const pid = own.proc.pid; await kid.report('', (await a.movie('Red Tide')).Id, 0)
    await until('each to end', () => Object.keys(all).every(n => own.log.includes(`plugin ${n} failed`) || own.log.includes(`plugin ${n}: came through`)));
    const kb = +/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]; assert.equal(own.proc.pid, pid); assert.ok(own.running); assert.ok(kb < 150000, `${kb} KB`); for (const p of await list()) if (all[p.Name]) assert.equal((await a.call('DELETE', `/Plugins/${p.Id}`)).status, 204)
  })

  test('PLUG-6 PLUG-7 one that breaks is stopped, and nobody else notices', { skip: TARGET !== 'peebee' }, async () => {
    asked = []; const wants = 'wants = ["film.started"]\nneeds = { read = ["watched"] }', bad = { Loops: 'while true do end', Deep: 'local function f() return 1 + f() end f()', Greedy: 'local t = {} while true do t[#t + 1] = string.rep("x", 1e5) .. #t end', Caught: 'while true do pcall(function() while true do end end) end', Typo: 'nothing.here = 1', Chatty: 'for i = 1, 1e6 do log("y") end' }
    for (const [name, lua] of Object.entries(bad)) put(name, head(name, wants), `function on.film_started(e) ${lua} end`, { enabled: true }); put('broken', head('Broken', wants), 'function on.film_started(e) if', { enabled: true }); await list()
    const f = await a.movie('Red Tide'); let slowest = 0
    // On a busy machine this program itself stands still at times, and that isn't the server's fault. A timer sees it.
    let held = 0, last = performance.now(); const beat = () => { const now = performance.now(); held += Math.max(0, now - last - 30); last = now }, pulse = setInterval(beat, 10).unref()
    for (let i = 0; i < 6; i++) { await kid.report('', f.Id, 0); for (let k = 0; k < 15; k++) { beat(); const t = performance.now(), before = held; assert.equal((await a.get('/Items?recursive=true')).status, 200); beat(); slowest = Math.max(slowest, performance.now() - t - (held - before)); await sleep(20) } } // sleep: somebody browses meanwhile
    await until('all to be stopped', async () => { const l = await list(); return [...Object.keys(bad), 'Broken'].every(n => l.find(p => p.Name === n).Status === 'Malfunctioned') }, 30000); clearInterval(pulse); assert.ok(slowest < 500, `${slowest} ms`)
    assert.match((await one('Loops')).Description, /too much time/); assert.match(own.log, /plugin Typo failed at film\.started: .*index a nil/); assert.equal((own.log.match(/plugin Loops failed/g) ?? []).length, 5); assert.ok((own.log.match(/plugin Chatty: /g) ?? []).length <= 250)
    // Only its own folder goes, and of a link only the link.
    const away = join(own.dir, 'elsewhere'); mkdirSync(away); writeFileSync(join(away, 'plugin.toml'), head('Linked', '')); writeFileSync(join(away, 'main.lua'), ''); symlinkSync(away, join(own.dir, 'plugins/linked'))
    for (const n of ['Loops', 'Linked']) assert.equal((await a.call('DELETE', `/Plugins/${(await one(n)).Id}/1.0`)).status, 204); assert.ok(!existsSync(join(own.dir, 'plugins/Loops')) && existsSync(join(own.dir, 'plugins/Deep')) && existsSync(join(away, 'main.lua'))); assert.equal((await a.call('DELETE', `/Plugins/${NOWHERE}`)).status, 404)
    for (const p of await list()) await a.call('DELETE', `/Plugins/${p.Id}`); assert.deepEqual([await list(), readdirSync(join(own.dir, 'plugins'))], [[], []])
  })

  test('PLUG-2 what else it hears of', { skip: TARGET !== 'peebee' }, async () => {
    asked = []; const example = f => readFileSync(fileURLToPath(new URL(`../docs/plugins/new-films/${f}`, import.meta.url)), 'utf8')
    put('new-films', example('plugin.toml').replace('"discord.com"', `"127.0.0.1:${at}"`), example('main.lua'), { enabled: true, settings: { webhook: `http://127.0.0.1:${at}/api/webhooks/1/x` }, home: [`127.0.0.1:${at}`] })
    const all = ['library.changed', 'user.signed_in', 'user.added', 'server.started']
    put('ears', head('Ears', `wants = ${JSON.stringify(all)}\nneeds = { read = ["watched"], web = ["127.0.0.1:${at}"] }`), all.map(e => `on.${e.replace('.', '_')} = function(e) web.post("http://127.0.0.1:${at}/", e) end`).join('\n'), { enabled: true, home: [`127.0.0.1:${at}`] }); await list()
    await a.post('/Users/New', { Name: 'Zoë "Z"', Password: 'zoe-zoe-zoe' }); await new Api(own.url).as('her phone', 'Zoë "Z"', 'zoe-zoe-zoe')
    const dir = join(tmp, 'more/New One (2020)'); mkdirSync(dir, { recursive: true }); copyFileSync(file('Red Tide (2019)'), join(dir, 'New One (2020).mp4')); await addLibrary(a, 'More', 'movies', dirname(dir)); await a.post('/Library/Refresh')
    const heard = () => said().map(JSON.parse); await until('all three', () => new Set(heard().map(e => e.event)).size === 3); const by = Object.fromEntries(heard().map(e => [e.event, e]))
    assert.deepEqual([by['user.added'].user.name, by['user.signed_in'].user.name, by['user.signed_in'].device, by['library.changed'].new.map(i => plain(i.name))], ['Zoë "Z"', 'Zoë "Z"', 'node', ['New One']]); assert.ok(Math.abs(by['user.added'].at - Date.now() / 1000) < 20)
    await until('the post', () => asked.some(x => x.path === '/api/webhooks/1/x')); assert.deepEqual(asked.filter(x => /webhooks/.test(x.path)).map(x => JSON.parse(x.body)), [{ embeds: [{ title: 'New in the library', description: 'New One (2020)' }] }])
    // A website that never answers doesn't keep the server from ending.
    put('patient', head('Patient', `wants = ["user.added"]\nneeds = { web = ["127.0.0.1:${at}"] }`), `function on.user_added(e) web.get("http://127.0.0.1:${at}/slow") end`, { enabled: true, home: [`127.0.0.1:${at}`] }); await a.post('/Users/New', { Name: 'late', Password: 'late-late-late' }); await until('the question', () => asked.some(x => x.path === '/slow'))
    const t = performance.now(); asked = []; await own.stop(); const took = performance.now() - t; assert.ok(took < 3000, `${took} ms`); await own.start(); await until('the start', () => heard().some(e => e.event === 'server.started'))
  })
})
