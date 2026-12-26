// Moves from a real Jellyfin to Peebee, as someone at home would: use the one, stop it, start the other in its
// place. Needs both programs, so it isn't part of the server's tests, which use a small database made by hand.
//   e2e/run.sh move
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Api, MEDIA, PASS, TARGET, USER, addLibrary, readyServer, scan, sleep, until } from './lib.mjs'
assert.equal(TARGET, 'jellyfin', 'run it with e2e/run.sh move')

const root = dirname(dirname(fileURLToPath(import.meta.url))), bin = process.env.PEEBEE ?? join(root, 'build/peebee'), ok = t => console.log(`✔ ${t}`)
const { server, admin } = await readyServer(), kid = (await admin.post('/Users/New', { Name: 'guppy', Password: 'guppy-Pass' })).json
await admin.post('/Users/New', { Name: 'nemo', Password: 'nemo-Pass' }).then(r => admin.post(`/Users/${r.json.Id}/Policy`, { ...r.json.Policy, MaxParentalRating: 10 }))
const tv = await admin.as('tv', 'guppy', 'guppy-Pass'), nemo = await admin.as('nemo-tv', 'nemo', 'nemo-Pass')
const red = await tv.movie('Red Tide'), long = await tv.movie('Long Drift'), ep = (await tv.episodes())[1]
await tv.watched(red.Id); await tv.watchTo(long.Id, 100); await tv.favourite(long.Id); await tv.watched(ep.Id); await tv.favourite((await tv.show()).Id); await nemo.watched(red.Id)
await tv.post('/Users/Configuration', { ...kid.Configuration, SubtitleMode: 'Always', SubtitleLanguagePreference: 'fre' }); await sleep(1000)
const add = async (n, more) => { const u = (await admin.post('/Users/New', { Name: n, Password: `${n}-Pass` })).json, a = await admin.as(`${n}-tv`, n, `${n}-Pass`); assert.equal((await admin.post(`/Users/${u.Id}/Policy`, { ...u.Policy, ...more })).status, 204); return a }
const dory = await add('dory', { EnableAllFolders: false, EnabledFolders: [(await admin.get('/UserViews')).json.Items.find(l => l.Name === 'Shows').Id], EnableContentDownloading: false, EnableRemoteAccess: false, EnableRemoteControlOfOtherUsers: true, MaxActiveSessions: 2, EnableAllDevices: false, EnabledDevices: ['dory-tv', 'new-dory'], AccessSchedules: [{ DayOfWeek: 'Everyday', StartHour: 0, EndHour: 24 }] }), hank = await add('hank', { IsDisabled: true })
assert.equal((await admin.post(`/Items/${long.Id}`, { ...(await admin.item(long.Id)), OfficialRating: 'R' })).status, 204); await sleep(1500)
// Jellyfin writes mixed.collection for one library and no .collection file for the other.
for (const [name, kind, files] of [['Together', 'mixed', ['Cove', 'Islands/Season 1/Islands S01E02']], ['Untyped', '', ['Dunes']]]) {
  const dir = join(server.dir, name)
  for (const f of files) {
    const path = join(dir, f + '.mp4')
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(join(MEDIA, 'movies/Red Tide (2019)/Red Tide (2019).mp4'), path)
  }
  assert.equal((await addLibrary(admin, name, kind, dir)).status, 204)
}
const music = ['MusicArtist', 'MusicAlbum', 'Audio', 'MusicVideo']
assert.equal((await admin.post('/Library/VirtualFolders?name=Records&collectionType=music&refreshLibrary=false', {
  LibraryOptions: { EnableRealtimeMonitor: false, PathInfos: [{ Path: join(MEDIA, 'music') }],
    TypeOptions: music.map(Type => ({ Type, MetadataFetchers: [], ImageFetchers: [] })) }
})).status, 204)
const songs = async () => (await tv.items('recursive=true&includeItemTypes=Audio')).Items
const videos = async () => (await tv.items('recursive=true&includeItemTypes=Movie,Episode')).Items
await scan(admin, 'the mixed libraries', async () => (await videos()).filter(i => i.RunTimeTicks > 0).length === 11)
await until('four songs', async () => (await songs()).filter(i => i.RunTimeTicks > 0).length === 4)
const ferry = (await songs()).find(i => i.Name === 'The Ferry')
await tv.favourite(ferry.Id)
await until('a favourite song', async () => (await tv.state(ferry.Id)).IsFavorite)
const island = (await videos()).find(i => i.SeriesName === 'Islands')
await tv.watched(island.Id)
await until('the episode to be watched', async () => (await tv.state(island.Id)).Played)
const evening = (await tv.post('/Playlists', { Name: 'Evening', Ids: [long.Id, red.Id, long.Id], UserId: kid.Id, IsPublic: false, Users: [{ UserId: nemo.userId, CanEdit: false }] })).json.Id, numbers = (await admin.post(`/Collections?name=Numbers&ids=${red.Id},${(await tv.show()).Id}`)).json.Id; await sleep(1500)
const nemoSaw = (await nemo.movies()).Items.map(i => i.Name).sort()
const before = { id: (await tv.get('/System/Info/Public')).json.Id, long: await tv.state(long.Id), red: await tv.state(red.Id) }; await server.stop()

const files = (d, at = '') => readdirSync(join(d, at), { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(d, join(at, e.name)) : [join(at, e.name)])
const print = () => { const h = createHash('sha256'); for (const f of files(server.dir).sort()) h.update(f).update(readFileSync(join(server.dir, f))).update(`${statSync(join(server.dir, f)).mtimeMs}`); return h.digest('hex') }
const old = print(), data = join(mkdtempSync(join(tmpdir(), 'move-')), 'peebee')
let log = '', proc
const start = async (...more) => {
  log = ''; proc = spawn(bin, ['--data', data, '--port', `${server.port}`, ...more], { stdio: ['ignore', 'ignore', 'pipe'] }); proc.stderr.on('data', d => { log += d }); const gone = new Promise(r => proc.on('exit', r))
  return Promise.race([gone, until('Peebee', async () => (await fetch(`${server.url}/System/Ping`)).ok, 20000).then(() => 'up')])
}
const stop = () => new Promise(r => { proc.on('exit', r); proc.kill('SIGTERM') })
try {
  assert.equal(await start('--jellyfin', join(server.dir, 'data')), 'up', log)
  // The same address and the same sign-in, as an app that knows nothing of this has them.
  assert.equal((await tv.get('/System/Info/Public')).json.Id, before.id); assert.equal((await tv.get('/Users/Me')).json.Id, kid.Id); ok('apps stay signed in, on what they take for the same server')
  const mixed = (await admin.get('/Library/VirtualFolders')).json.filter(l => ['Together', 'Untyped'].includes(l.Name))
  assert.deepEqual(mixed.map(l => [l.Name, l.CollectionType]).sort(), [['Together', 'mixed'], ['Untyped', undefined]])
  await until('the scan', async () => (await videos()).length === 11 && /someone watched in Jellyfin (is here|have)/.test(log), 30000)
  const moved = (await videos()).find(i => i.SeriesName === 'Islands')
  assert.deepEqual([moved.Type, moved.ParentIndexNumber, moved.IndexNumber, moved.UserData.Played], ['Episode', 1, 2, true])
  assert.ok(await tv.movie('Cove')); assert.ok(await tv.movie('Dunes')); ok('both mixed libraries and a watched episode')
  assert.equal((await tv.get('/UserViews')).json.Items.find(l => l.Name === 'Records')?.CollectionType, 'music')
  const tracks = await songs(), favourite = tracks.find(i => i.UserData.IsFavorite)
  assert.equal(tracks.length, 4)
  assert.deepEqual([favourite.Name, favourite.Album], ['The Ferry', 'Low Water'])
  assert.deepEqual((await tv.get(`/Audio/${favourite.Id}/stream.flac?static=true`)).buf, readFileSync(join(MEDIA, 'music/Copper Finch/Low Water/02.flac')))
  ok('the music library, a favourite song and its original sound')
  const now = async n => (await tv.movie(n)).UserData, l = await now('Long Drift'), r = await now('Red Tide')
  assert.deepEqual([r.Played, r.PlayCount, r.LastPlayedDate?.slice(0, 19)], [true, before.red.PlayCount, before.red.LastPlayedDate.slice(0, 19)]); assert.deepEqual([l.Played, l.IsFavorite, l.PlaybackPositionTicks], [false, true, before.long.PlaybackPositionTicks]); ok('watched, when, resume point and favourite')
  const fin = (await tv.items('recursive=true&includeItemTypes=Series')).Items.find(i => i.Name === 'Fin Tales')
  assert.deepEqual((await tv.get(`/Shows/${fin.Id}/Episodes?userId=${tv.userId}`)).json.Items.map(e => e.UserData.Played), [false, true, false]); assert.equal(fin.UserData.IsFavorite, true); ok('episodes, and a favourite show')
  assert.equal((await admin.get('/Users/Me')).json.Policy.IsAdministrator, true); assert.equal((await admin.movie('Red Tide')).UserData.Played, false); ok('the administrator is one, with a history of their own')
  const as = (n, p) => new Api(server.url, `new-${n}`).signIn(n, p).then(r => r.status); assert.deepEqual([await as('guppy', 'guppy-Pass'), await as(USER, PASS), await as('guppy', 'wrong')], [200, 200, 401]); ok('everyone keeps their password')
  assert.deepEqual([(await nemo.get('/Users/Me')).json.Policy.MaxParentalRating, await as('nemo', 'nemo-Pass'), (await nemo.movie('Red Tide')).UserData.Played], [10, 200, true])
  assert.deepEqual((await nemo.movies()).Items.map(i => i.Name).sort(), nemoSaw); assert.ok(!nemoSaw.some(n => /Long Drift/.test(n)) && (await admin.movie('Long Drift'))); ok('someone with limits keeps them, their password and their sign-in')
  assert.deepEqual([await as('dory', 'dory-Pass'), (await dory.get('/UserViews')).json.Items.map(l => l.Name), (await dory.movies()).TotalRecordCount, (await dory.get('/Users/Me')).json.Policy.EnableContentDownloading], [200, ['Shows'], 0, false]); assert.deepEqual([(await dory.get('/Users/Me')).json.Policy.EnableRemoteControlOfOtherUsers, (await tv.get('/Users/Me')).json.Policy.EnableRemoteControlOfOtherUsers, (await dory.get('/Users/Me')).json.Policy.EnableRemoteAccess, (await tv.get('/Users/Me')).json.Policy.EnableRemoteAccess, (await dory.get('/Users/Me', { headers: { 'X-Forwarded-For': '203.0.113.7' } })).status], [true, false, false, true, 403]); assert.deepEqual([(await dory.get('/Users/Me')).json.Policy.MaxActiveSessions, (await dory.get('/Users/Me')).json.Policy.EnabledDevices], [2, ['dory-tv', 'new-dory']]); ok('and so does someone who sees one library')
  assert.deepEqual([(await hank.get('/Users/Me')).status, await as('hank', 'hank-Pass')], [401, 403]); ok('whoever was switched off still is')
  const inside = async (who, id) => (await who.get(`/Playlists/${id}/Items`)).json?.Items?.map(i => i.Name.replace(/ \(.*/, '')); assert.deepEqual([await inside(tv, evening), await inside(admin, evening), await inside(nemo, evening), (await tv.get(`/Playlists/${evening}/Users`)).json, (await tv.get(`/Items?parentId=${numbers}`)).json.Items.map(i => i.Name.replace(/ \(.*/, '')).sort()], [['Long Drift', 'Red Tide', 'Long Drift'], undefined, ['Red Tide'], [{ UserId: nemo.userId, CanEdit: false }], ['Fin Tales', 'Red Tide']]); ok('playlists and collections, with their order, and who may see them')
  const conf = (await tv.get('/Users/Me')).json.Configuration; assert.deepEqual([conf.SubtitleMode, conf.SubtitleLanguagePreference], ['Always', 'fre']); ok('settings')
  await stop(); assert.equal(print(), old); assert.deepEqual(readdirSync(data).filter(f => /copy/.test(f)), []); ok("nothing in Jellyfin's folder has changed, and no copy of it is left")
  assert.equal(await start('--jellyfin', join(server.dir, 'data')), 'up'); assert.match(log, /set up already/); assert.equal((await now('Red Tide')).Played, true); await stop(); ok('starting again with the same option changes nothing')
  await server.start(); assert.equal((await tv.get('/Users/Me')).status, 200); assert.equal((await tv.state(red.Id)).Played, true); ok('and Jellyfin still works, for whoever wants to go back')
} finally { if (proc?.exitCode === null) proc.kill('SIGKILL'); if (log) console.log(log.trim().replace(/^/gm, '    ')); await server.close().catch(() => {}); rmSync(dirname(data), { recursive: true, force: true }) }
