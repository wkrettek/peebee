// The pictures of our own Linux player, as they are on the screen. Runs with e2e/run.sh player.
import { after, before } from 'node:test'
import { player as test } from './shard.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { Api, PASS, USER, addLibrary, finishSetup, scan, sleep, talking, until } from './lib.mjs'
import { Person, SIZE } from './clients.mjs'
import { openDoor } from './door.mjs'
import { Room, film as speaking, now } from './ear.mjs'
import { Eye } from './eye.mjs'
import { due, film, key, truth } from './films.mjs'
import { Server } from './server.mjs'

const LONG = 'line.mp4', FILMS = ['h264.mp4', 'opengop.mkv', 'record.ts', 'vfr.mkv', 'small.webm'], named = f => f.replace('.', ' '), dir = mkdtempSync(join(tmpdir(), 'player-'))
// Room for the starts of two films, and not for a third.
const ROOM = 9e6; let server, api, door, person, app, eye, room
before(async () => {
  for (const f of [...FILMS, LONG]) { mkdirSync(join(dir, named(f))); symlinkSync(film(f), join(dir, named(f), named(f) + extname(f))) }
  // One that a test changes.
  mkdirSync(join(dir, 'Again')); symlinkSync(film(LONG), join(dir, 'Again/Again.mp4'))
  // Its pictures say their number, and its sound says its second.
  mkdirSync(join(dir, 'Lips')); speaking(join(dir, 'said'), 20); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', film('h264.mp4'), '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', join(dir, 'said'), '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'flac', join(dir, 'Lips/Lips.mkv')])
  // Its first sound says the seconds, and its second one is a tone, and marked as the usual one. A subtitle beside a film is counted before the film's own tracks.
  mkdirSync(join(dir, 'Tongues')); writeFileSync(join(dir, 'Tongues/Tongues.en.srt'), '1\n00:00:15,000 --> 00:00:16,000\nx\n'); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', film('h264.mp4'), '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', join(dir, 'said'), '-map', '0:v', '-map', '1:a', '-map', '0:a', '-c:v', 'copy', '-c:a', 'flac', '-metadata:s:a:0', 'language=ger', '-disposition:a:0', '0', '-metadata:s:a:1', 'language=eng', '-disposition:a:1', 'default', '-default_mode', 'passthrough', join(dir, 'Tongues/Tongues.mkv')]); rmSync(join(dir, 'said'))
  // Sound, and no picture at all.
  mkdirSync(join(dir, 'Song')); const song = join(tmpdir(), `song-${process.pid}`); speaking(song, 20); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'f32le', '-ar', '48000', '-ac', '2', '-i', song, '-c:a', 'flac', join(dir, 'Song/Song.mkv')]); rmSync(song)
  room = await new Room().open(); process.env.PULSE_SERVER = room.env.PULSE_SERVER; process.env.PEEBEE_STARTS_ROOM = `${ROOM}`
  mkdirSync(join(dir, 'screen recording')); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', film('h264.mp4'), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p', '-c:a', 'copy', join(dir, 'screen recording/screen recording.mkv')])
  // One that our player can't decode, of 5 minutes, or no server remembers a place in it. Every 20 s it begins anew.
  mkdirSync(join(dir, 'Other')); const part = join(dir, 'part.mkv'); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', join(dir, 'Lips/Lips.mkv'), '-c:v', 'wmv2', '-b:v', '3M', '-g', '120', '-c:a', 'libopus', '-b:a', '192k', part])
  writeFileSync(join(dir, 'list'), `file '${part}'\n`.repeat(16)); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list'), '-c', 'copy', join(dir, 'Other/Other.mkv')]); for (const f of ['part.mkv', 'list']) rmSync(join(dir, f))
  server = await Server.fresh(); await finishSetup(server.url); api = await new Api(server.url).as('player'); await addLibrary(api, 'Films', 'movies', dir)
  await scan(api, 'the films', async () => (await api.movies()).Items.filter(i => i.RunTimeTicks).length === FILMS.length + 7)
  // Where somebody left it.
  await api.watchTo((await api.movies()).Items.find(i => i.Name === 'Other').Id, 203.3)
  door = await openDoor(server.url); person = new Person(door.url); app = await person.open(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.see(named(FILMS[0]), { role: 'button' })
  eye = await Eye.open(app.display); eye.tell('watch 0 0 1280 720')
}, { timeout: 120000 })
after(async () => { eye?.close(); await person?.leave(); await door?.close(); await server?.close(); room?.close(); rmSync(dir, { recursive: true, force: true }) })

test('Observe the first picture on Home', { timeout: 90000 }, async () => {
  const usual = (await api.get('/System/Configuration')).json, it = (await api.movies()).Items.find(i => i.Name === 'Again'), kept = join(person.home, '.cache/peebee/starts'), t = truth(LONG), seen = () => eye.seen.filter(s => s.top >= 0), files = () => { try { return readdirSync(kept).filter(f => !f.endsWith('.new')).length } catch { return 0 } }, was = files()
  await api.post('/System/Configuration', { ...usual, MinResumeDurationSeconds: 0 })
  try {
    // Nobody opens its page. It is only on Home.
    // The other lists come late, so an old one still says that nobody has begun it.
    door.lag(/Items(\/Latest)?$/i, 2000); await api.watchTo(it.Id, 40); await app.click('Back', 'button'); await app.see('Resume Again', { role: 'button' }); await until('its start is kept', () => files() > was, 15000); await sleep(300) // sleep: it is put away
    const last = door.log.length; const stored = capture(); door.always({ late: 60000 }); door.lag(/PlaybackInfo/i, 3000); door.told.length = 0; const { x, y, w, h } = await app.see('Resume Again', { role: 'button' }); eye.seen.length = 0
    const at = await eye.press(`move ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`, 'click'); try { await until('the first picture', () => seen().length > 0, 3000) } finally {
      const controls = (await app.controls()).filter(c=>c.role==='heading'||['Resume Again','Play','Pause','Back'].includes(c.name)).map(c=>[c.name,c.x,c.y])
      const trace = join(kept,'../observed-turn')
      const probe = {turn: existsSync(trace) ? readFileSync(trace, 'utf8') : 'none', ready: seen().length>0, arrival: Math.round(seen()[0]?.t-at), controls, requested: door.log.slice(last).map(l=>[l.path.includes(it.Id),l.range,l.given]), stored, after:capture(), frames:eye.seen.slice(0,3).map(s=>s.top)}
      console.log('PROBE_RESULT', JSON.stringify(probe))
    }; assert.ok(seen()[0].t - at < 500, `it came ${(seen()[0].t - at).toFixed(0)} ms after Resume`)
    const first = t.numbers[due(t.times, 40)], full = t.numbers[key(t.keys, due(t.times, 40))]; assert.ok(seen()[0].top >= full && seen()[0].top < first + 3, `it goes on with ${seen()[0].top}, not ${full} to ${first}`); assert.ok(!door.told.some(x => JSON.parse(x.body).PlaySessionId), 'the server has answered already')
  } finally { door.lag(null); door.always({}); await door.shut(); await door.open() }
  function capture() {
    return readdirSync(kept).filter(f=>!f.endsWith('.new')).map(f=>{
      const b=readFileSync(join(kept,f))
      return JSON.parse(b.subarray(-8 - Number(b.readBigUInt64BE(b.length-8)),-8)).blocks.sort((a,b)=>a-b)
    })
  }
})
