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

/// It is our own player that plays, and not the one before it, which runs ffmpeg.
const ours = () => { const children = execFileSync('ps', ['-o', 'comm=', '--ppid', `${app.proc.pid}`], { encoding: 'utf8' }); assert.match(children, /peebee-decode/); assert.doesNotMatch(children, /ffmpeg/) }
/// Goes from a film back to the list.
const leave = async () => {
  // The paused player also has Play and Back. Wait for a button that belongs to the film's page.
  const page = ms => until('Play on the film page', async () => await app.find('Add to a list', 'button') && await app.find('Play', 'button'), ms)
  // The first press may only leave the full screen. A second one too early would leave the film's page as well.
  await app.key('Escape'); await page(1500).catch(() => app.key('Escape')); await page(10000)
  await app.click('Back', 'button'); await app.gone('Add to a list'); await app.see('Films', { role: 'heading' })
}
/// Opens a film, does something in it, and goes back to the list.
let began = 0
const watching = async (name, what) => {
  // What the eye says is read late while a key is pressed, so what it saw of the film before may still come.
  await app.click(named(name), 'button')
  await Promise.all([app.see(named(name), { role: 'heading' }), waitForPlay(10000), eye.still(150)])
  eye.seen.length = 0; began = door.log.length; await app.click('Play', 'button'); await until('the first picture', () => eye.seen.some(s => s.top >= 0), 5000)
  try { await what(truth(name)) } finally { await leave() }
}
/// Stops at the film's very start.
const rest = async () => {
  const n = eye.seen.length; await sleep(300) // sleep: long enough to see whether it plays
  if (eye.seen.length > n + 2) await eye.press('key space'); await eye.press('key Left'); await eye.press('key Left'); await eye.still(300)
}
/// The slider's place for a time, and the time that a dot of it is.
const slider = async (to, long = 20) => {
  if (!(await app.find('Position'))) { eye.tell('move 640 300', 'move 660 310'); await app.see('Position') }
  // The knob's middle stays half its width inside.
  const b = await app.see('Position'), from = b.x + 7, wide = b.w - 14, x = Math.round(from + wide * to / long); return { x, y: Math.round(b.y + b.h / 2), to: (x - from) / wide * long, dot: long / wide }
}
/// All numbers since `at` have to lie between the keyframe and the picture of `to`, and the last one has to be it.
const only = ({ times, keys, numbers }, seen, to, loose = 0) => {
  const first = numbers[key(keys, due(times, to - loose))], from = numbers[due(times, to - loose)], end = numbers[due(times, to + loose)], tops = seen.filter(s => s.top >= 0).map(s => s.top)
  assert.ok(tops.length, 'no picture came'); assert.deepEqual(tops.filter(n => n < first || n > end), [], `only ${first} to ${end} belong to ${to.toFixed(2)} s`)
  assert.ok(tops.at(-1) >= from && tops.at(-1) <= end, `it ends at ${tops.at(-1)}, not at ${from} to ${end}`); assert.equal(seen.at(-1).bottom, tops.at(-1), 'the picture is whole')
}

for (const name of FILMS) {
  test(`APP-3490 a jump shows the picture of the new time: ${name}`, { timeout: 30000 }, () => watching(name, async t => {
    await rest(); assert.equal(eye.seen.findLast(s => s.top >= 0).top, 0, 'the start')
    const jump = async (how, to, loose) => { eye.seen.length = 0; await eye.press(...how); await until('a picture', () => eye.seen.length, 5000); await eye.still(300); only(t, eye.seen, to, loose) }
    await jump(['key Right'], 10); await jump(['key Left'], 0)
    assert.deepEqual(door.log.slice(began).map(l => l.path).filter(p => !/\/stream/.test(p)), [], 'nobody had to convert it')
    const { x, y, to, dot } = await slider(13.3); await jump([`move ${x} ${y}`, 'click'], to, dot); await jump(['key Left'], to - 10, dot)
  }))
}

const waitForPlay = async (ms = 5000) => {
  let previous
  await until('Play to settle inside the window', async () => {
    const play = await app.find('Play', 'button'), settled = play && play.y === previous && play.y >= 0 && play.y + play.h <= SIZE.height
    previous = play?.y
    return settled
  }, ms)
}

test('APP-3495 a film that it can\'t show plays converted', { timeout: 30000 }, async () => {
  const n = door.log.length; door.lists.length = 0
  await app.click('screen recording', 'button')
  await waitForPlay()
  eye.seen.length = 0; door.next({}); door.next({ late: 2000 }); await app.click('Play', 'button')
  // The first piece is enough for the first picture.
  await until('a picture', () => eye.seen.some(s => s.top >= 0), 10000); assert.ok(!door.log.slice(n).filter(l => /hls1/.test(l.path))[1]?.status, 'it waited for the second piece')
  // For two hours it is 1.8 MB, and compressed 23 KB.
  assert.match(door.lists.at(-1).packed, /gzip/, 'the list of the pieces may come compressed')
  // Jellyfin's first list says whether the sound is copied. Ours only leads to the other.
  assert.deepEqual(door.lists.map(l => l.path.split('/').at(-1)), process.env.TARGET === 'jellyfin' ? ['master.m3u8', 'main.m3u8'] : ['main.m3u8'])
  await until('pictures, one after another', () => new Set(eye.seen.filter(s => s.top >= 0).map(s => s.top)).size > 10, 10000); ours()
  await app.key('Escape'); await app.see('Play', { role: 'button' }); await app.click('Back', 'button'); await app.see('Films', { role: 'heading' })
})

// Linux counts the time a runnable thread waits for a CPU in nanoseconds. Sample the
// main threads when we already check the film. A missing counter says nothing about delay.
function cpuWait(pid) {
  try { return Number(readFileSync(`/proc/${pid}/schedstat`, 'utf8').trim().split(/\s+/)[1]) / 1e6 }
  catch { return NaN }
}

function sampleWait(count) {
  return { at: Number(process.hrtime.bigint()) / 1e6, count, wait: [app.proc.pid, app.x.pid, eye.kid.pid, process.pid].map(cpuWait) }
}
function showWait(ctx, samples, pictures) {
  // The eye and hrtime both use CLOCK_MONOTONIC. Lines group pictures by when we received them.
  const start = samples[0].at
  ctx.diagnostic('ms since test start | CPU wait since previous check in ms (app Xvfb eye test, - unavailable) | picture@ms')
  for (const [i, sample] of samples.entries()) {
    const prev = samples[i - 1], wait = sample.wait.map((w, j) => {
      const ms = w - prev?.wait[j]
      return Number.isFinite(ms) ? Math.round(ms) : '-'
    })
    const frames = pictures.slice(prev?.count ?? 0, sample.count).map(s => `${s.top}@${Math.round(s.t - start)}`)
    ctx.diagnostic(`${Math.round(sample.at - start)} | ${wait.join(' ')} | ${frames.join(' ')}`)
  }
}

for (const name of ['opengop.mkv', 'vfr.mkv']) {
  test(`APP-3494 a film shows each picture once, whole, and when it is due: ${name}`, { timeout: 30000 }, ctx => {
    const samples = [sampleWait(0)]
    return watching(name, async t => {
      const seen = () => eye.seen.filter((s, i, a) => s.top >= 0 && (s.top !== a[i - 1]?.top || s.bottom !== a[i - 1]?.bottom))
      try {
        await until('three seconds of film', () => {
          const pictures = seen()
          samples.push(sampleWait(pictures.length))
          return pictures.length > 72
        }, 6000)
        // The first ones may wait for the start.
        const all = seen().slice(2), from = all[0].top; assert.deepEqual(all.map(s => [s.top, s.bottom]), t.numbers.slice(t.numbers.indexOf(from)).slice(0, all.length).map(n => [n, n]))
        const late = all.map(s => s.t - t.times[t.numbers.indexOf(s.top)] * 1000), usual = [...late].sort((a, b) => a - b)[late.length >> 1], off = late.map(l => Math.round(l - usual)); assert.ok(off.filter(o => Math.abs(o) > 25).length <= 1, `off by ${off} ms`)
      } catch (error) {
        showWait(ctx, samples, seen())
        throw error
      }
    })
  })
}

test('APP-3491 of many jumps in a hurry the last one counts', { timeout: 30000 }, () => watching('record.ts', async t => {
  await rest(); const places = []; for (const s of [13, 3, 12, 6, 14, 1, 9, 15, 4, 11, 2, 17.2]) places.push(await slider(s))
  const n = eye.presses.length; for (const { x, y } of places) { eye.tell(`move ${x} ${y}`, 'click'); await sleep(15) } // sleep: a very quick hand
  await until('the presses', () => eye.presses.length === n + places.length, 2000); const at = eye.presses.at(-1), { to, dot } = places.at(-1); await eye.still(300)
  // The ones before may still be on their way when the last press comes. After the first right one there is no other. The last
  // place is the only one behind its keyframe, or an earlier jump's keyframe would count as right.
  const right = numbers => numbers.filter(s => s.t > at && s.top >= 0), after_ = right(eye.seen), end = t.numbers[due(t.times, to + dot)], start = t.numbers[key(t.keys, due(t.times, to - dot))]
  const first = after_.findIndex(s => s.top >= start && s.top <= end); assert.ok(first >= 0, 'the last place never came'); only(t, after_.slice(first), to, dot); assert.ok(after_.at(-1).t - at < 1000, 'it took over a second')
}))

test('APP-3492 the picture moves while a key is held', { timeout: 30000 }, async () => {
  // Slowly, so that hardly any of it is loaded. Then backwards from the end, where nothing is.
  door.always({ rate: 5e5 })
  try {
    await watching(LONG, async t => {
      await rest(); const { x, y, to, dot } = await slider(85, 90), n = eye.presses.length + 1, all = 7; await eye.press(`move ${x} ${y}`, 'click'); await until('the end', () => eye.seen.at(-1).top > 80 * 24, 5000)
      // Each piece takes longer to come than the key does.
      door.always({ late: 120 }); eye.seen.length = 0; eye.tell(`hold Left ${all} 60`); await until('all presses', () => eye.presses.length === n + all, 5000); await eye.still(1000)
      const last = t.numbers[due(t.times, to - 10 * all)], way = new Set(eye.seen.filter(s => s.top > last + 48).map(s => Math.floor(s.top / 240)));
      assert.ok(way.size > 1, `it was seen at only ${way.size} places on the way`); assert.ok(Math.abs(eye.seen.at(-1).top - last) <= Math.ceil(dot * 24) + 1, `it ends at ${eye.seen.at(-1).top}, not at ${last}`)
    })
  } finally { door.always({}) }
})

test('APP-3493 the jump begins when the slider is pressed', { timeout: 40000 }, async () => {
  door.always({ rate: 5e5 })
  try {
    await watching(LONG, async t => {
      await rest(); const spots = []; for (const s of [70, 45, 20]) spots.push(await slider(s, 90))
      const up = async () => { const n = eye.ups.length; eye.tell('up'); await until('it is let go', () => eye.ups.length > n, 2000); return eye.ups[n] }
      const down = async ({ x, y }) => { eye.tell(`move ${x} ${y}`); await eye.still(300); eye.seen.length = 0; await eye.press('down'); await sleep(1200) } // sleep: long enough for the slow line
      const comes = async ({ to, dot }) => { await until('a picture', () => eye.seen.some(s => s.top >= 0), 5000); await eye.still(600); only(t, eye.seen, to, dot) }
      // Each piece takes 150 ms to come, and a jump needs more than one.
      door.always({ late: 150 }); await down(spots[0]); assert.deepEqual(eye.seen.filter(s => s.top >= 0), [], 'nothing is seen while it is held')
      let at = await up(); await comes(spots[0]); const ms = eye.seen.find(s => s.top >= 0).t - at; assert.ok(ms < 150, `it came ${ms.toFixed(0)} ms after it was let go`)
      // Held in one place, and let go in another.
      await down(spots[1]); eye.tell(`move ${spots[2].x} ${spots[2].y}`); await up(); await comes(spots[2])
    })
  } finally { door.always({}) }
})

test('APP-4730 a film is got ready while its page is open', { timeout: 60000 }, async () => {
  const helpers = () => { try { return execFileSync('pgrep', ['-c', '-P', `${app.proc.pid}`, 'peebee-decode'], { encoding: 'utf8' }).trim() } catch { return '0' } }
  const id = Object.fromEntries((await api.movies()).Items.map(i => [i.Name, i.Id]))
  const back = async () => { await app.click('Back', 'button'); await app.see('Films', { role: 'heading' }) }, films = n => door.log.slice(n).filter(l => l.path.toLowerCase().includes(id.Lips))
  try {
    // Each piece takes half a second to come. A film that begins only with Play needs more than one.
    door.told.length = 0; door.always({ late: 500 }); eye.seen.length = 0; await room.listen(); let n = door.log.length; await app.click('Lips', 'button'); await until('it is asked for', () => films(n).length > 1, 5000); await sleep(2500) // sleep: long enough for the slow line
    assert.deepEqual(eye.seen.filter(s => s.top >= 0), [], 'nothing is seen of it'); assert.deepEqual(door.told, [], 'the server isn\'t told'); assert.equal(helpers(), '1')
    const { x, y, w, h } = await app.see('Play', { role: 'button' }), at = await eye.press(`move ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`, 'click'); await until('the first picture', () => eye.seen.some(s => s.top >= 0), 5000)
    const first = eye.seen.find(s => s.top >= 0); assert.ok(first.t - at < 400, `it came ${(first.t - at).toFixed(0)} ms after Play`); assert.ok(first.top < 3, `it begins with ${first.top}`)
    door.always({}); await until('it is heard', () => room.marks().length > 1, 8000); assert.ok(room.marks()[0].at / 1e6 > at, 'not before Play'); await until('the server is told', () => door.told.length, 3000); await leave()
    // Of one that has to be converted only the list is fetched, and Play needs no other.
    n = door.log.length; door.lists.length = 0; await app.click('screen recording', 'button'); await until('its list', () => door.lists.at(-1)?.path.endsWith('main.m3u8'), 5000); await sleep(600) // sleep: a piece would be asked for by now
    const lists = door.lists.length; assert.deepEqual(door.log.slice(n).filter(l => /hls1/.test(l.path)), [], 'nothing is converted'); await app.click('Play', 'button'); await until('pictures', () => eye.seen.filter(s => s.top >= 0).length > 10, 10000); assert.equal(door.lists.length, lists, 'the list is asked for once'); await leave(); await until('it hears of the end', () => door.told.some(t => /stopped/i.test(t.path)), 3000)
    // The server has forgotten it meanwhile. It is asked anew, and nobody notices.
    door.lists.length = 0; await app.click('screen recording', 'button'); await until('its list again', () => door.lists.length === lists, 5000); await sleep(300); door.next({ refuse: 404 }); eye.seen.length = 0; await app.click('Play', 'button') // sleep: the list is here
    await until('pictures all the same', () => eye.seen.filter(s => s.top >= 0).length > 10, 10000); assert.equal(door.lists.length, 2 * lists, 'it is asked for anew'); await leave()
    // The first piece of one film hangs. Another one is opened meanwhile, and then the late piece comes.
    await until('it hears that the film is over', () => door.told.some(t => /stopped/i.test(t.path)), 3000); n = door.log.length; door.told.length = 0; door.next({ hang: 2500 }); await app.click('Lips', 'button'); await until('it is asked for', () => films(n).length, 5000); await back(); await until('its helper is gone', () => helpers() === '0', 2000)
    await watching('h264.mp4', async t => { await sleep(3000); const tops = eye.seen.filter(s => s.top >= 0).map(s => s.top); assert.ok(tops.length > 48, 'it plays'); assert.ok(tops.every((v, i) => !i || v > tops[i - 1]), `${tops}`) }) // sleep: until the late piece has come
    assert.ok(door.told.length); assert.equal(films(n).length, 1, 'nothing more was fetched of the first'); assert.deepEqual(door.told.filter(t => t.body.includes(id.Lips)), [], 'the server never hears that it plays')
  } finally { door.always({}) }
})

test('APP-5870 going on with a film while the server keeps it waiting', { timeout: 90000 }, async () => {
  const usual = (await api.get('/System/Configuration')).json, it = (await api.movies()).Items.find(i => i.Name === 'Again'), kept = join(person.home, '.cache/peebee/starts'), t = truth(LONG), seen = () => eye.seen.filter(s => s.top >= 0), f = join(dir, 'Again/Again.mp4'), files = () => { try { return readdirSync(kept).filter(f => !f.endsWith('.new')) } catch { return [] } }
  await api.post('/System/Configuration', { ...usual, MinResumeDurationSeconds: 0 })
  const epoch = performance.now()
  const trace = async tag => {
    const controls = (await app.controls()).filter(c => c.role === 'heading' || /^(Again|Back|Play|Resume from 0:40|Add to a list|Song|Pause)$/.test(c.name))
    const starts = files().map(file => {
      try {
        const data = readFileSync(join(kept,file))
        return JSON.parse(data.subarray(-8 - Number(data.readBigUInt64BE(data.length - 8)), -8)).blocks
      } catch { return 'missing' }
    })
    console.log('TRACE', process.env.RETURN, Math.round(performance.now()-epoch),tag, JSON.stringify({controls: controls.map(c=>[c.name,c.role,c.x,c.y]),starts,media: door.log.slice(-4).map(l=>[l.path.includes(it.Id),l.range,l.given])}))
  }
  const press = async () => { const { x, y, w, h } = await app.see('Resume from 0:40', { role: 'button' }); eye.seen.length = 0; return eye.press(`move ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`, 'click') }
  const back = async () => {
    if (process.env.RETURN === 'normal') await app.click('Back','button')
    else {
      const {x,y,w,h} = await app.see('Back',{role:'button'})
      app.x11('mousemove','--window',app.win,Math.round(x+w/2),Math.round(y+h/2),'click','--delay','0',1)
      if(process.env.RETURN === 'settled') await app.gone('Add to a list')
    }
    await app.see('Films',{role:'heading'})
    await trace('after-back')
  }
  try {
    await trace('before'); await api.watchTo(it.Id, 40); await app.click('Again', 'button'); await until('its start is kept', () => files().length === 1, 10000); await trace('kept'); await back()
    // From now on nothing about a film comes any more.
    door.always({ late: 60000 }); const n = door.log.length; await app.click('Again', 'button'); await app.see('Resume from 0:40', { role: 'button' }); await sleep(1500) // sleep: a person reads
    await trace('press'); const at = await press(); await until('the first picture', () => seen().length > 0, 3000).catch(async e => { await trace('miss'); throw e }); await trace('first'); assert.ok(seen()[0].t - at < 400, `it came ${(seen()[0].t - at).toFixed(0)} ms after Resume`)
    const first = t.numbers[due(t.times, 40)]; assert.ok(Math.abs(seen()[0].top - first) < 3, `it goes on with ${seen()[0].top}, not ${first}`); await until('five seconds of it', () => seen().at(-1).top > first + 5 * 24, 8000)
    assert.ok(door.log.slice(n).every(l => l.given === 0), 'nothing came from the server')
    // The server is back before what was kept is over, and nobody notices.
    door.always({}); await door.shut(); await door.open(); eye.seen.length = 0; await until('it plays on past what was kept', () => seen().length && seen().at(-1).top > first + 15 * 24, 15000); const tops = seen().map(s => s.top), gaps = seen().slice(1).map((s, i) => s.t - seen()[i].t); assert.ok(tops.every((v, i) => !i || v > tops[i - 1]), 'in their order'); assert.ok(Math.max(...gaps) < 200, `it stood for ${Math.max(...gaps).toFixed(0)} ms`)
    await leave()
    // Another file is there now. Nobody is shown the old one for long, and its start is gone.
    await api.watchTo(it.Id, 40); rmSync(f); copyFileSync(film('long.mp4'), f); await app.click('Again', 'button'); await press(); await until('pictures of the new one', () => seen().some(s => s.top >= 0), 8000); await leave()
    // Signing out takes them all along.
    await api.watchTo(it.Id, 40); await app.click('Again', 'button'); await until('the new one is kept', () => files().length === 1, 10000); await back(); await app.click('Back', 'button'); await app.click('Settings', 'button'); await app.click('Sign out', 'button')
    // Not even an unfinished piece.
    const any = () => { try { return readdirSync(kept) } catch { return [] } }; await until('nothing is left', () => any().length === 0, 5000); await sleep(500); assert.deepEqual(any(), []) // sleep: something may still be on its way
  } finally { door.always({}); await door.open(); rmSync(f, { force: true }); symlinkSync(film(LONG), f); await api.watched(it.Id, false); await api.post('/System/Configuration', usual); if (await app.find('Password')) { await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.see(named(FILMS[0]), { role: 'button' }) } }
})

test('APP-5871 going on from Home while the server is slow', { timeout: 90000 }, async () => {
  const usual = (await api.get('/System/Configuration')).json, it = (await api.movies()).Items.find(i => i.Name === 'Again'), kept = join(person.home, '.cache/peebee/starts'), t = truth(LONG), seen = () => eye.seen.filter(s => s.top >= 0), files = () => { try { return readdirSync(kept).filter(f => !f.endsWith('.new')).length } catch { return 0 } }, was = files()
  await api.post('/System/Configuration', { ...usual, MinResumeDurationSeconds: 0 })
  try {
    // Nobody opens its page. It is only on Home.
    // The other lists come late, so an old one still says that nobody has begun it.
    door.lag(/Items(\/Latest)?$/i, 2000); await api.watchTo(it.Id, 40); await app.click('Back', 'button'); await app.see('Resume Again', { role: 'button' }); await until('its start is kept', () => files() > was, 15000); await sleep(300) // sleep: it is put away
    door.always({ late: 60000 }); door.lag(/PlaybackInfo/i, 3000); door.told.length = 0; const { x, y, w, h } = await app.see('Resume Again', { role: 'button' }); eye.seen.length = 0
    const at = await eye.press(`move ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`, 'click'); await until('the first picture', () => seen().length > 0, 3000); assert.ok(seen()[0].t - at < 500, `it came ${(seen()[0].t - at).toFixed(0)} ms after Resume`)
    const first = t.numbers[due(t.times, 40)], full = t.numbers[key(t.keys, due(t.times, 40))]; assert.ok(seen()[0].top >= full && seen()[0].top < first + 3, `it goes on with ${seen()[0].top}, not ${full} to ${first}`); assert.ok(!door.told.some(x => JSON.parse(x.body).PlaySessionId), 'the server has answered already')
    // The answer comes, and nobody sees it.
    await until('four seconds of it', () => seen().at(-1).top > first + 4 * 24, 8000); door.always({}); await door.shut(); await door.open(); await until('the server hears its number', () => door.told.some(x => JSON.parse(x.body).PlaySessionId), 20000); await until('it plays on', () => seen().at(-1).top > first + 13 * 24, 15000)
    const tops = seen().map(s => s.top), gaps = seen().slice(1).map((s, i) => s.t - seen()[i].t); assert.ok(tops.every((v, i) => !i || v > tops[i - 1]), 'in their order'); assert.ok(Math.max(...gaps.slice(5)) < 200, `it stood for ${Math.max(...gaps).toFixed(0)} ms`)
    // Closed before the answer, its place is kept all the same.
    const place = async () => (await api.movies()).Items.find(i => i.Id === it.Id).UserData.PlaybackPositionTicks / 1e7
    await app.key('Escape'); await app.see('Resume Again', { role: 'button' }); await until('its new place', async () => await place() > 50, 5000); const left = await place(); door.lag(/PlaybackInfo/i, 15000); door.told.length = 0; eye.seen.length = 0
    await app.click('Resume Again', 'button'); await until('two seconds of it', () => seen().length > 48, 8000); await app.key('Escape'); await until('its last place', async () => await place() > left + 1, 5000); assert.ok(!door.told.some(x => JSON.parse(x.body).PlaySessionId), 'the server had answered')
    // The server says no two seconds later: the library was taken from them, say. The film ends, and the next press shows nothing of it.
    const says = async () => await app.find("Can't play this") || await app.find(/file is missing/)
    await app.see('Resume Again', { role: 'button' }); door.lag(/PlaybackInfo/i, 2000, 404); eye.seen.length = 0; await app.click('Resume Again', 'button'); await until('the first picture', () => seen().length > 0, 3000); await until('it says so', says, 5000); await sleep(300); const n = seen().length; await sleep(700); assert.equal(seen().length, n, 'it goes on after a no') // sleep: it would play
    await app.key('Escape'); await app.see('Resume Again', { role: 'button' }); eye.seen.length = 0; await app.click('Resume Again', 'button'); await until('it says so again', says, 5000); assert.equal(seen().length, 0, 'it is shown after a no')
  } finally { door.lag(null); door.always({}); await door.open(); await app.key('Escape'); await app.see('Resume Again', { role: 'button', ms: 1500 }).catch(() => app.key('Escape')); await app.click('Films', 'button'); await app.see(named(FILMS[0]), { role: 'button' }); await api.watched(it.Id, false); await api.post('/System/Configuration', usual) }
})

test('APP-5876 what the pointer rests on is ready before the press', { timeout: 60000 }, async () => {
  const usual = (await api.get('/System/Configuration')).json, it = (await api.movies()).Items.find(i => i.Name === 'Again'), seen = () => eye.seen.filter(s => s.top >= 0)
  const helpers = () => { try { return execFileSync('pgrep', ['-c', '-P', `${app.proc.pid}`, 'peebee-decode'], { encoding: 'utf8' }).trim() } catch { return '0' } }
  await api.post('/System/Configuration', { ...usual, MinResumeDurationSeconds: 0 })
  try {
    await api.watchTo(it.Id, 40); await app.click('Back', 'button'); const { x, y, w, h } = await app.see('Resume Again', { role: 'button' }), on = `move ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`
    // Home keeps its start first, and is done with that.
    await sleep(3000); await until('nothing is got ready', () => helpers() === '0', 10000); door.told.length = 0; eye.seen.length = 0 // sleep: its turn comes
    eye.tell(on); await until('it is got ready', () => helpers() === '1', 2000); await sleep(1500); assert.equal(helpers(), '1', 'it stays ready') // sleep: until its first picture is there, and a while longer
    eye.tell('move 2 2'); await until('it is let go of', () => helpers() === '0', 2000)
    eye.tell(on); await until('it is got ready again', () => helpers() === '1', 2000); await sleep(1500); assert.deepEqual(seen(), [], 'nothing is seen of it'); assert.deepEqual(door.told, [], 'the server isn\'t told') // sleep: until its first picture is there
    door.lag(/PlaybackInfo/i, 3000); const at = await eye.press('click'); await until('the first picture', () => seen().length > 0, 3000); assert.ok(seen()[0].t - at < 200, `it came ${(seen()[0].t - at).toFixed(0)} ms after the press`)
    await until('it plays on', () => seen().at(-1).top > seen()[0].top + 48, 8000)
  } finally { door.lag(null); await app.key('Escape'); await app.see('Resume Again', { role: 'button', ms: 1500 }).catch(() => app.key('Escape')); await app.click('Films', 'button'); await app.see(named(FILMS[0]), { role: 'button' }); await api.watched(it.Id, false); await api.post('/System/Configuration', usual) }
})

test('APP-34957 the next episode is ready before the one that is on has ended', { timeout: 60000 }, async () => {
  const own = mkdtempSync(join(tmpdir(), 'serial-')), season = join(own, 'Serial (2001)/Season 01'), api = await new Api(server.url).as('serial'); mkdirSync(season, { recursive: true })
  for (const [n, f] of [[1, 'h264.mp4'], [2, LONG]]) copyFileSync(film(f), join(season, `Serial S01E0${n}.mp4`))
  try {
    await addLibrary(api, 'Serials', 'tvshows', own); const all = async () => (await api.items('recursive=true&includeItemTypes=Episode')).Items; await scan(api, 'the episodes', async () => (await all()).filter(i => i.RunTimeTicks > 0).length === 2)
    const two = (await all()).find(i => i.IndexNumber === 2).Id, plain = id => id.replaceAll('-', '').toLowerCase(), asked = () => door.log.filter(l => plain(l.path).includes(plain(two)))
    await app.click('Back', 'button'); await app.click('Serials', 'button'); await app.click('Serial', 'button'); await until('Play', async () => (await app.buttons()).some(b => /^Play/.test(b)), 10000); eye.seen.length = 0
    await app.click((await app.buttons()).find(b => /^Play/.test(b)), 'button'); await until('two seconds of the first', () => eye.seen.some(s => s.top > 48), 10000)
    await until('the start of the second', () => asked().some(l => l.given > 0), 5000); await sleep(1000) // sleep: its first picture is decoded, and nothing on the screen says so
    // From now on nothing new comes from the server.
    door.always({ late: 60000 }); door.lag(/PlaybackInfo/i, 3000); eye.tell('move 640 300', 'move 660 310'); const { x, y, w, h } = await app.see('Next episode', { role: 'button' }); await until('late pictures of the first', () => eye.seen.some(s => s.top > 96), 5000)
    const at = await eye.press(`move ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`, 'click'), first = () => eye.seen.find(s => s.t > at && s.top >= 0 && s.top < 24)
    await until('the second one', first, 3000); assert.ok(first().t - at < 300, `it came ${(first().t - at).toFixed(0)} ms after the click`)
    await until('five seconds of it', () => eye.seen.some(s => s.t > first().t && s.top > 5 * 24), 8000)
  } finally { door.lag(null); door.always({}); await api.del('/Library/VirtualFolders?name=Serials'); rmSync(own, { recursive: true, force: true }); for (let i = 0; i < 6 && !await app.find('Films', 'button'); i++) { await app.key('Escape'); await sleep(500) } await app.click('Films', 'button'); await app.see(named(FILMS[0]), { role: 'button' }) } // sleep: the page before it comes
})

test('APP-5875 a film goes on for a while without the server, and leaves no memory behind', { timeout: 60000 }, async () => {
  // How much of the film's blocks the app has in memory, in MB.
  const held = () => { let mine = false, kb = 0; for (const l of readFileSync(`/proc/${app.proc.pid}/smaps`, 'utf8').split('\n')) { if (/^[0-9a-f]+-[0-9a-f]+ /.test(l)) mine = l.includes('memfd:peebee-film'); else if (mine && l.startsWith('Rss:')) kb += +l.match(/\d+/)[0] } return kb / 1024 }
  try {
    await watching(LONG, async () => {
      // 60 seconds are 14.3 MB, and all of it is 21 MB. What the network still holds doesn't count.
      await until('a minute of it', () => held() > 13.5, 10000); await sleep(1000); assert.ok(held() < 18, `${held()} MB came`) // sleep: more would come if it wanted more
      await door.shut(); const at = eye.seen.at(-1).t; await until('it still plays 15 s later', () => eye.seen.at(-1).t > at + 15000, 17000); assert.ok(held() > 13.5, `${held()} MB while it plays`); await door.open()
    })
    await until('its memory is free', () => held() < 5, 5000)
  } finally { await door.open() }
})

test('APP-5872 little is kept of films, and only of those that are still there', { timeout: 60000 }, async () => {
  const usual = (await api.get('/System/Configuration')).json, me = (await api.get('/Users/Me')).json, all = (await api.movies()).Items, kept = join(person.home, '.cache/peebee/starts'), three = ['line mp4', 'Again', 'Lips'].map(n => all.find(i => i.Name === n))
  const files = () => { try { return readdirSync(kept).filter(f => !f.endsWith('.new')).map(f => ({ f, size: statSync(join(kept, f)).size, at: statSync(join(kept, f)).mtimeMs })).sort((a, b) => a.at - b.at) } catch { return [] } }
  let eyes; await api.post('/System/Configuration', { ...usual, MinResumeDurationSeconds: 0 })
  try {
    // What other tests left goes first, because nothing is begun any more.
    const home = async () => { await app.click('Settings', 'button'); await app.see('Sign out', { role: 'button' }); await app.click('Back', 'button') }
    for (const i of all) await api.watched(i.Id, false); await app.click('Back', 'button'); await home(); await until('nothing is kept', () => files().length === 0, 8000)
    // All three are got ready, one after the other, and the first one has to go for the third. The system tells of each, however short it lies there.
    const came = []; mkdirSync(kept, { recursive: true }); eyes = watch(kept, (_, f) => { if (!f.endsWith('.new') && !came.includes(f)) came.push(f) })
    for (const i of three) await api.watchTo(i.Id, 10); await home(); for (const i of three) await app.see(`Resume ${i.Name}`, { role: 'button' })
    await until('all three', () => came.length === 3 && files().length === 2, 20000); assert.deepEqual(files().map(f => f.f).sort(), came.slice(1).sort(), 'not the oldest one went'); assert.ok(files().reduce((n, f) => n + f.size, 0) <= ROOM, JSON.stringify(files()))
    // The library is taken from them. At the next look at Home nothing of it is left.
    assert.equal((await api.post(`/Users/${me.Id}/Policy`, { ...me.Policy, EnableAllFolders: false, EnabledFolders: [] })).status, 204)
    assert.equal(files().length, 2); await home(); await until('nothing is left', () => files().length === 0, 8000)
  } finally { eyes?.close(); await api.post(`/Users/${me.Id}/Policy`, me.Policy); for (const i of three) await api.watched(i.Id, false); await api.watchTo(all.find(i => i.Name === 'Other').Id, 203.3); await api.post('/System/Configuration', usual); await app.click('Settings', 'button'); await app.see('Sign out', { role: 'button' }); await app.click('Back', 'button'); await app.click('Films', 'button'); await app.see(named(FILMS[0]), { role: 'button' }) }
})

test('APP-5873 APP-5874 the app opens with what it knew', { timeout: 90000 }, async () => {
  const usual = (await api.get('/System/Configuration')).json, me = (await api.get('/Users/Me')).json, all = (await api.movies()).Items, [other, again] = ['Other', 'Again'].map(n => all.find(i => i.Name === n)), two = new Person(door.url), kept = join(two.home, '.cache/peebee/lists')
  const files = () => { try { return readdirSync(kept, { recursive: true }).map(String).filter(f => f.includes('/')).map(f => f.split('/')[1]).sort() } catch { return [] } }, button = (n, ms) => a.see(n, { role: 'button', ms }); let a
  await api.post('/System/Configuration', { ...usual, MinResumeDurationSeconds: 0 })
  try {
    await api.watchTo(other.Id, 100); a = await two.open(); await a.fill('Name', USER); await a.fill('Password', PASS); await a.click('Sign in', 'button'); await button('Resume Other'); await a.click('Films', 'button'); await a.see('Films', { role: 'heading' }); await button(named(FILMS[0]))
    const library = () => files().filter(f => f.startsWith('library')); await until('they are kept', () => library().length === 1 && files().length === 6, 5000)
    for (const f of readdirSync(kept, { recursive: true })) { const s = statSync(join(kept, String(f))); assert.equal(s.mode & 0o777, s.isFile() ? 0o600 : 0o700, String(f)) }
    // Without the server.
    await door.shut(); a = await two.reopen(); await button('Resume Other', 1000); await a.click('Films', 'button'); await button(named(FILMS[0]), 1000)
    // With one that takes its time. Meanwhile somebody watched on elsewhere, and began another film.
    await a.close(); await door.open(); await api.watchTo(other.Id, 160); await api.watchTo(again.Id, 40); door.lag(/./, 1500); a = await two.open(); await button('Resume Other', 1000); assert.ok(!await a.find('Resume Again', 'button'), 'the server has answered already')
    const place = async () => (await a.find('Position', 'slider'))?.value; door.told.length = 0; await a.click('Resume Other', 'button'); await until('the old place', async () => await place() === '1:40', 1000); await until('the newer place', async () => await place() === '2:40', 8000)
    door.lag(null); await until('the server hears of it', () => door.told.length > 0, 10000); assert.ok(door.told.every(x => !(JSON.parse(x.body).PositionTicks < 160e7)), door.told.map(x => x.body).join()); await a.key('Escape'); await button('Resume Again', 10000); assert.ok((await api.movies()).Items.find(i => i.Id === other.Id).UserData.PlaybackPositionTicks >= 160e7, 'the newer place is lost')
    // The library is taken from them. How it was is still there at the start, and goes with the answer.
    door.lag(null); await api.post(`/Users/${me.Id}/Policy`, { ...me.Policy, EnableAllFolders: false, EnabledFolders: [] }); a = await two.reopen(); await a.gone('Films', 8000); await until('its list is gone', () => library().length === 0, 5000); assert.ok(!await a.find('Resume Other', 'button'))
    await a.click('Settings', 'button'); await a.click('Sign out', 'button'); await until('nothing is left', () => files().length === 0, 5000)
  } finally { door.lag(null); await door.open(); await two.leave(); await api.post(`/Users/${me.Id}/Policy`, me.Policy); await api.watched(again.Id, false); await api.watchTo(other.Id, 203.3); await api.post('/System/Configuration', usual) }
})

test('APP-3515 a film to its last picture', { timeout: 30000 }, async () => {
  await app.click(named('h264.mp4'), 'button'); await app.click('Play', 'button'); await until('the first picture', () => eye.seen.some(s => s.top >= 0), 5000)
  const { x, y } = await slider(18); eye.seen.length = 0; await eye.press(`move ${x} ${y}`, 'click'); await app.see('Play', { role: 'button' }); await app.click('Back', 'button'); await app.see('Films', { role: 'heading' })
  // The last quarter of a second, when nothing more comes from the helper.
  const last = truth('h264.mp4').numbers.at(-1); assert.deepEqual(eye.seen.map(s => s.top).filter(n => n > last - 6), [5, 4, 3, 2, 1, 0].map(n => last - n))
})

test('APP-3497 APP-6930 the server goes away while a film plays, and comes back', { timeout: 60000 }, async () => {
  // Hardly faster than the film, so that little of it is loaded ahead. At 5e5 it stops right where a piece ends, and luck decides.
  door.always({ rate: 5.5e5 })
  try {
    await watching(LONG, async () => {
      const shown = () => eye.seen.filter(s => s.top >= 0).map(s => s.top), stands = async () => { await eye.still(1000, 30000); await app.see('Loading'); return shown() }
      await until('it plays', () => shown().length > 24, 5000); eye.seen.length = 0; await door.shut()
      const loaded = await stands(), last = loaded.at(-1), steps = loaded.slice(1).map((n, i) => n - loaded[i])
      assert.equal(await app.find('Try lower quality'), undefined, 'one stop is not enough')
      assert.ok(loaded.length > 24, `only ${loaded.length} pictures were loaded`); assert.ok(steps.every(n => n > 0 && n < 3), `never back, and never far: ${steps}`); assert.deepEqual(steps.slice(-8), Array(8).fill(1), 'the last ones too')
      eye.seen.length = 0; await door.open(); await until('it goes on', () => shown().length > 24, 10000); assert.ok(shown()[0] > last && shown()[0] < last + 3, `after ${last} came ${shown()[0]}`); assert.ok(!(await app.find('Loading')))
      await door.shut(); const there = (await stands()).at(-1)
      // The second stop offers a way to need less data, without changing the stream by itself.
      await app.click('Try lower quality', 'button'); await app.see('1 Mbps', { role: 'button' })
      assert.equal((await app.see('Original', { role: 'button' })).value, 'On')
      await app.click('Original', 'button'); await app.gone('Try lower quality', 2000)
      eye.seen.length = 0; const at = await eye.press('key Left'); const back = Math.max(0, there - 240); await until('the part that is loaded', () => shown().some(n => n >= back + 12), 3000)
      // The nearest keyframe may show first. There is one every 48 pictures.
      assert.ok(shown().every(n => n > back - 51 && n <= there), `ten seconds before ${there} came ${shown()}`); assert.ok(shown().some(n => Math.abs(n - back) < 3), `${back} is among ${shown()}`); assert.ok(eye.seen[0].t - at < 1000, 'at once')
      await stands(); await eye.press('key space'); eye.seen.length = 0; await door.open(); await until('it is loaded', async () => !(await app.find('Loading')), 10000); assert.deepEqual(shown(), [], 'it stays paused')
    })
  } finally { await door.open(); door.always({}) }
})

test('APP-34950 the sound of a film is heard with its picture, and only then', { timeout: 40000 }, async () => {
  await app.click('Lips', 'button'); eye.seen.length = 0; await room.listen(); await room.further(100); await app.click('Play', 'button'); await until('the first picture', () => eye.seen.some(s => s.top >= 0), 5000)
  try {
    // The first half of each second encodes its number. Press in the gap between tones.
    const press = async (key, second) => {
      if (second !== undefined) {
        const signal = AbortSignal.timeout(5000)
        while (!eye.seen.some(s => s.top >= second * 24 + 16)) await once(eye.kid.stdout, 'data', { signal })
      }
      return await eye.press(`key ${key}`) * 1e6
    }
    const stops = await press('space', 2)
    await sleep(800) // sleep: listen for silence while paused
    const goes = await press('space'), jumps = await press('Right', 3)
    const hushed = await press('m', 15), loud = await press('m', 16), ends = await press('space', 18)
    await room.further(300)
    const seen = eye.seen.filter(s => s.top >= 0).map(s => ({ t: s.t * 1e6, at: s.top / 24 })), shown = t => { const s = seen.findLast(s => s.t <= t); return s ? s.at + Math.min((t - s.t) / 1e9, 1 / 24) : NaN }
    // A number that a key cut off can't be understood.
    const cut = m => [stops, jumps, hushed, ends].some(p => p > m.at && p < m.at + 6e8), marks = room.marks().filter(m => !cut(m)), off = marks.map(m => ({ second: m.second, off: Math.round((m.second - shown(m.at)) * 1000) }))
    assert.ok(marks.some(m => m.at < stops) && marks.some(m => m.at > goes && m.at < jumps) && marks.some(m => m.at > jumps && m.at < hushed) && marks.some(m => m.at > loud), `heard only ${JSON.stringify(off)}`)
    assert.deepEqual(off.filter(m => !(Math.abs(m.off) < 60)), [], 'the sound is not with its picture')
    const x = room.heard(), most = (from, to) => { let v = 0; for (let i = Math.round((from - room.zero) / 1e9 * 48000); i < (to - room.zero) / 1e9 * 48000; i++) v = Math.max(v, Math.abs(x[i])); return v }
    assert.ok(most(stops + 15e7, goes) < .001, 'it is heard while the film stands still'); assert.ok(most(hushed + 15e7, loud) < .001, 'it is heard while it is muted')
  } finally { await leave() }
})

test('APP-34956 a song plays, stands still, jumps and ends', { timeout: 40000 }, async () => {
  await app.click('Song', 'button'); await app.see('Play', { role: 'button' }); await room.listen(); await room.further(100); began = door.log.length; await app.click('Play', 'button'); const at = Date.now()
  const wait = ms => sleep(ms), press = async key => await eye.press(`key ${key}`) * 1e6 // sleep: it plays, and is listened to
  // Seek between the numbered tones. Waiting for the key acknowledgement can itself take 200 ms.
  await wait(2800); ours(); const stops = await press('space'); await wait(800); const goes = await press('space')
  await wait(900 - (now() - goes) / 1e6); const jumps = await press('Right'); await wait(2100 - (now() - jumps) / 1e6)
  const { x, y, to } = await slider(17.5), moves = await eye.press(`move ${x} ${y}`, 'click') * 1e6
  // It ends by itself, and with its last tone.
  await app.see('Play', { role: 'button', ms: 6000 }); await room.further(300); assert.ok(Date.now() - at < 12500, 'it ends late'); await app.click('Back', 'button'); await app.see('Films', { role: 'heading' })
  // Its very first tone may come before the speakers are awake.
  const marks = room.marks().filter(m => m.second), part = (a, b) => marks.filter(m => m.at > a && m.at < b).map(m => m.second); assert.deepEqual([part(0, stops), part(stops + 15e7, goes), part(goes, jumps), part(moves, Infinity)], [[1, 2], [], [3], [18, 19]], `to ${to}`)
  const after = part(jumps, moves); assert.ok(after.length >= 2 && after[0] >= 13 && after[0] <= 14 && after.every((n, i) => n === after[0] + i), `${after}`)
  assert.deepEqual(door.log.slice(began).map(l => l.path).filter(p => !/\/stream/.test(p)), [], 'nobody had to convert it')
})

test('APP-3518 a film that the server converts', { timeout: 90000 }, async () => {
  await eye.still(150); eye.seen.length = 0
  await app.click('Other', 'button'); await room.listen(); const tried = door.log.length; await app.click('Resume from 3:23', 'button')
  // The numbers and the spoken seconds begin anew every 20 s. A keyframe may show first, and an encoder can make a number unreadable.
  const all = [], shown = () => eye.seen.filter(s => s.top >= 0), here = async (what, to) => {
    const n = Math.round(to % 20 * 24), right = s => s.t >= at + 100 && Math.abs(s.top - n) < 6; await until(what, () => shown().some(right), 15000); await until('it plays on', () => shown().length > shown().findIndex(right) + 36, 5000)
    const from = shown().findIndex(right), before = shown().slice(0, from), tops = shown().slice(from).map(s => s.top)
    assert.ok(before.every(s => s.top <= n && s.top > n - 145 || s.t < at + 200),
      `${what}: ${before.map(s => at ? `${s.top} at ${Math.round(s.t - at)} ms` : s.top)} before ${n}`)
    assert.ok(tops.slice(1).every((t, i) => t > tops[i] && t < tops[i] + 4), `${what}: ${tops}`); all.push(...shown()); eye.seen.length = 0
    // FFmpeg takes a time that lies over a minute before the first one for a clock that has begun anew.
    const says = await app.position(); assert.ok(says > to - 1 && says < to + 6, `${what}: the app says ${says}`)
  }
  let at = 0; const go = async (to, what) => { const b = await app.see('Position').catch(async () => { eye.tell('move 640 300', 'move 660 310'); return await app.see('Position') }), x = Math.round(b.x + 7 + (b.w - 14) * to / 320); eye.seen.length = 0; at = await eye.press(`move ${x} ${Math.round(b.y + b.h / 2)}`, 'click'); await here(what, (x - b.x - 7) / (b.w - 14) * 320) }
  await here('where it was left', 203.3)
  assert.ok(!door.log.slice(tried).some(l => /\/stream$/.test(l.path)), 'the file itself is not tried')
  ours()
  for (const to of [65, 251, 247, 33, 309]) await go(to, `a jump to ${to} s`)
  await until('the end', async () => !(await app.find('Position')) && await app.find('Play', 'button'), 20000); assert.ok(eye.seen.findLast(s => s.top >= 0).top > 470, 'the last picture')
  all.push(...shown()); await room.further(200); const seen = all.map(s => ({ t: s.t * 1e6, at: s.top / 24 })), pic = t => { const s = seen.findLast(s => s.t <= t); return s ? s.at + Math.min((t - s.t) / 1e9, 1 / 24) : NaN }
  const off = room.marks().map(m => Math.round((m.second - pic(m.at)) * 1000)).filter(o => Math.abs(o) < 900); assert.ok(off.length >= 12, `heard ${off.length} seconds`); assert.deepEqual(off.filter(o => Math.abs(o) > 80), [], 'the sound is with its picture')
  // Two clicks before the first piece is there, the second while the first still has its turn.
  const n = door.log.length, piece = () => door.log.slice(n).find(l => /hls1/.test(l.path)); door.next({ after: 0, hang: 500 }); await app.click('Play', 'button'); const b = await app.see('Position'); while (!piece()?.status) await sleep(5) // sleep: until looks too rarely
  const spot = to => `move ${Math.round(b.x + 7 + (b.w - 14) * to / 320)} ${Math.round(b.y + b.h / 2)}`, x = +spot(65).split(' ')[1]
  // The first press may still be on its way to us when we send the second.
  const first = eye.presses.length
  await sleep(300); eye.tell(spot(200.7), 'click'); await sleep(60) // sleep: a hand
  eye.seen.length = 0; eye.tell(spot(65), 'click')
  await until('both presses', () => eye.presses.length === first + 2, 2000)
  at = eye.presses[first + 1]
  await here('the second of two clicks', (x - b.x - 7) / (b.w - 14) * 320)
  // The film breaks here for good, as when the server made a piece anew while it was read. It is opened anew at its place.
  const helper = () => { try { return +execFileSync('pgrep', ['-P', `${app.proc.pid}`, 'peebee-decode']) } catch { return 0 } }, was = await app.position()
  for (let i = 0; i < 3; i++) { const p = await until('a helper', () => helper(), 5000); process.kill(p, 'SIGKILL'); await until('another helper', () => helper() && helper() !== p, 5000) }
  eye.seen.length = 0; await until('it plays on', () => shown().length > 36, 10000); const now = await app.position(); assert.ok(now >= was && now < was + 12, `${was} and then ${now}`)
  await leave()
})

const playTongues = async () => {
  // The player can fetch the file as soon as the film's page opens.
  const n = door.log.length
  await app.click('Tongues', 'button'); await room.listen(); await room.further(100); await waitForPlay()
  eye.seen.length = 0; await app.click('Play', 'button')
  return n
}

test('APP-34951 a film is heard in the language of the person, and as the file that it is', { timeout: 30000 }, async () => {
  const usual = (await api.get('/Users/Me')).json.Configuration, set = c => api.post(`/Users/Configuration?userId=${api.userId}`, { ...usual, ...c })
  const id = (await api.movie('Tongues')).Id
  const heard = async () => {
    const n = await playTongues()
    try {
      await room.further(3200)
      const requests = door.log.slice(n).filter(l => l.path.toLowerCase().includes(`/${id}/`))
      const file = requests.some(l => l.given > 0) && requests.every(l => l.path.endsWith('/stream'))
      return { says: room.marks().some(m => m.second === 1), loud: room.heard().some(x => Math.abs(x) > .05), file }
    } finally { await leave() }
  }
  try {
    await set({ AudioLanguagePreference: 'ger', PlayDefaultAudioTrack: false }); assert.deepEqual(await heard(), { says: true, loud: true, file: true }, 'German, the first')
    await set({}); assert.deepEqual(await heard(), { says: false, loud: true, file: true }, 'the usual one, the second')
  } finally { await set({}) }
})
test('APP-34953 another sound track while the film plays', { timeout: 30000 }, async () => {
  const film = (await api.items('recursive=true&searchTerm=Tongues&fields=MediaStreams')).Items[0]
  const [german, english] = film.MediaStreams.filter(m => m.Type === 'Audio').map(m => m.DisplayTitle.replace(/ - Default$/, '')), at = () => Number(process.hrtime.bigint())
  const n = await playTongues()
  await until('the first picture', () => eye.seen.some(s => s.top >= 0), 5000)
  try {
    await room.further(1500)
    assert.ok(door.log.slice(n).some(l => l.path.toLowerCase().includes(`/${film.Id}/`) && l.given > 0), 'received bytes for Tongues')
    await app.click('Audio', 'button'); await app.click(german, 'button'); const says = at(); await room.further(4200); await app.click('Audio', 'button'); await app.click(english, 'button')
    const tone = at(), recording = 1700
    // A freeze on the last switch has no next picture to measure the gap against.
    await room.further(recording)
    await until('a picture past the English recording', () => eye.seen.findLast(s => s.top >= 0)?.t >= tone / 1e6 + recording, 5000)
    // The number that the change cut off can't be understood.
    const seen = eye.seen.filter(s => s.top >= 0), marks = room.marks().filter(m => m.at < tone - 6e8 || m.at > tone + 5e8), off = marks.map(m => { const s = seen.find(s => s.top === m.second * 24); return s ? Math.round(m.at / 1e6 - s.t) : NaN })
    assert.ok(marks.length >= 3 && marks[0].at < says + 1.6e9 && marks.at(-1).at < tone + 5e8, JSON.stringify(marks.map(m => [m.second, (m.at - says) / 1e6]))); assert.deepEqual(off.filter(o => !(Math.abs(o) < 60)), [], `${off}`)
    const x = room.heard(), quiet = t => { const i = Math.round((t - room.zero) / 1e9 * 48000); return !x.slice(i, i + 4800).some(v => Math.abs(v) > .02) }; assert.ok(!quiet(says + 5e8), 'German is late'); assert.ok(!quiet(tone + 5e8), 'English is late')
    for (let i = 1; i < seen.length; i++) {
      const a = seen[i - 1], b = seen[i], gap = b.t - a.t
      if (a.t <= says / 1e6 - 500) continue
      assert.ok(gap < 150, `the picture stood still for ${gap.toFixed(0)} ms between ${a.top} and ${b.top}, starting ${Math.round(a.t - says / 1e6)} ms from German and ${Math.round(a.t - tone / 1e6)} ms from English`)
    }
  } finally { await leave() }
})

test('APP-1191 a film from a phone is upright', { timeout: 30000 }, async () => {
  // Blue, with red in the corner where its first row begins. Three quarters clockwise bring that corner to the lower left.
  const own = mkdtempSync(join(tmpdir(), 'phone-')), ff = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...a], { maxBuffer: 1e8 }), api = await new Api(server.url).as('player')
  mkdirSync(join(own, 'Phone')); ff('-f', 'lavfi', '-i', 'color=blue:s=640x360:r=25:d=5,drawbox=0:0:320:180:red:fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(own, 'flat.mp4')); ff('-display_rotation', '90', '-i', join(own, 'flat.mp4'), '-c', 'copy', join(own, 'Phone/Phone.mp4')); rmSync(join(own, 'flat.mp4'))
  try {
    await addLibrary(api, 'Phones', 'movies', own); await scan(api, 'the film', async () => (await api.movies()).Items.some(i => i.Name === 'Phone' && i.RunTimeTicks))
    await app.click('Back', 'button'); await app.see('Home', { role: 'heading' })
    // Home can show the same film under Recently added.
    await app.click('Phones', 'button'); await app.see('Phones', { role: 'heading' })
    await app.click('Phone', 'button'); await app.click('Play', 'button')
    const shot = join(own, 'shot.png'), corners = async () => { await app.screenshot(shot); const d = ff('-i', shot, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'); return [[540, 180], [740, 180], [540, 540], [740, 540], [200, 360]].map(([x, y]) => { const [r, , b] = d.subarray((y * 1280 + x) * 3); return r > 150 ? 'red' : b > 150 ? 'blue' : 'black' }).join(' ') }
    await until('the film, upright', async () => { const c = await corners(); if (c !== 'blue blue red blue black') throw Error(c); return true }, 5000)
  } finally { await api.del('/Library/VirtualFolders?name=Phones'); rmSync(own, { recursive: true, force: true }) }
})

test('APP-3230 the quality follows the line, where that is switched on', { timeout: 90000 }, async () => {
  const pieces = from => door.log.slice(from).filter(l => /hls1/.test(l.path) && l.status === 200)
  const other = new Person(door.url), mine = await other.open(); let look
  // After the tests before this one, the sign-in of `api` no longer holds.
  try { await talking(await new Api(server.url).as('switch'), async () => {
    await mine.fill('Name', USER); await mine.fill('Password', PASS); await mine.click('Sign in', 'button'); await mine.click('Films', 'button'); await mine.click('Other', 'button')
    look = await Eye.open(mine.display); look.tell('watch 0 0 1280 720'); await room.listen(); const n = door.log.length, at = await until('the button', async () => { for (const b of ['Play', 'Resume from 3:23']) if (await mine.find(b, 'button')) return b }); await mine.click(at, 'button')
    const shown = () => look.seen.filter(s => s.top >= 0); await until('it plays', () => shown().length > 72, 10000)
    const first = pieces(n).at(-1).rate; assert.deepEqual(new Set(pieces(n).map(l => l.rate)), new Set([first]), 'as the list has it, while the line is good')
    // The line gives a third of what the film takes. Without a change its ten seconds in hand are soon gone.
    const slow = door.log.length; door.always({ rate: 60000 }); await sleep(32000) // sleep: the film goes on for so long
    const all = pieces(slow), changes = all.filter((l, i) => l.rate !== (i ? all[i - 1].rate : first)); assert.ok(changes.length >= 1 && changes.length <= 2, `${changes.length} changes: ${all.map(l => l.rate)}`)
    assert.ok(changes.every(l => l.joined && l.rate > 0)); assert.ok(all.at(-1).given * 1.5 < all[0].given, `${all.map(l => l.given)} bytes`)
    const seen = shown(), odd = seen.slice(1).map((s, i) => [(s.top - seen[i].top + 480) % 480, Math.round(s.t - seen[i].t)]).filter(([step, ms]) => step < 1 || step > 3 || ms > 400); assert.deepEqual(odd, [], 'every picture in its turn, and it never stands still')
    // The film says its second, and begins anew every 20 s.
    const said = room.marks().map(m => m.second), jumps = said.slice(1).map((n, i) => (n - said[i] + 20) % 20); assert.ok(said.length > 30, `${said}`); assert.ok(jumps.every(n => n === 1), `${said}`)
  }) } finally { door.always({}); look?.close(); await other.leave() }
})

test('APP-8150 embedded decoder cache-file fallback handles unusable dir, stale cache pruning, corruption, and mid-session deletion', { timeout: 90000 }, async () => {
  const client = process.env.PEEBEE_CLIENT ?? process.env.PEEBEE_NATIVE ?? new URL('../build/peebee-client', import.meta.url).pathname
  const base = mkdtempSync(join(tmpdir(), 'cache-fb-'))
  const badRt = join(base, 'rt-bad'), cacheRoot = join(base, 'cache'), cacheDir = join(cacheRoot, 'peebee')
  mkdirSync(join(badRt, 'peebee'), { recursive: true }); chmodSync(join(badRt, 'peebee'), 0o770)
  mkdirSync(cacheDir, { recursive: true }); chmodSync(cacheDir, 0o700)
  const stale = join(cacheDir, 'peebee-decode-00000000000000000000000000000000'); writeFileSync(stale, 'old', { mode: 0o500 })
  const fbEnv = { ...process.env, PEEBEE_DECODER_NO_MEMFD: '1', XDG_RUNTIME_DIR: badRt, XDG_CACHE_HOME: cacheRoot, HOME: base }
  const saved = Object.fromEntries(['PEEBEE_DECODER_NO_MEMFD', 'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME'].map(k => [k, process.env[k]]))
  const two = new Person(door.url); let a
  try {
    // 1. CLI exec_embedded fallback: skips group-writable XDG_RUNTIME_DIR/peebee, extracts 0500 into XDG_CACHE_HOME/peebee, and prunes stale sibling.
    const k1 = spawnSync(client, ['--kinds'], { env: fbEnv, encoding: 'utf8', timeout: 15000 })
    assert.equal(k1.status, 0, k1.stderr); assert.ok(JSON.parse(k1.stdout).video.includes('h264'))
    assert.ok(!existsSync(stale), 'stale peebee-decode-* file was not pruned')
    const files = readdirSync(cacheDir).filter(f => f.startsWith('peebee-decode-'))
    assert.equal(files.length, 1, `expected 1 cached decoder in ${cacheDir}, got ${files}`)
    const cached = join(cacheDir, files[0])
    assert.equal(statSync(cached).mode & 0o777, 0o500, 'cached decoder must be 0500')
    // 2. Corrupted cached file of the same size must be detected by byte comparison and rewritten.
    chmodSync(cached, 0o700)
    const orig = readFileSync(cached), corrupt = Buffer.from(orig); corrupt[0] ^= 0xff; corrupt[corrupt.length - 1] ^= 0xff
    writeFileSync(cached, corrupt); chmodSync(cached, 0o500)
    const k2 = spawnSync(client, ['--kinds'], { env: fbEnv, encoding: 'utf8', timeout: 15000 })
    assert.equal(k2.status, 0, k2.stderr); assert.ok(readFileSync(cached).equals(orig), 'corrupted cache file was not rewritten')
    // 3. Real peebee-client GUI start_embedded -> spawn_from_cache + mid-session deletion recovery.
    rmSync(cached)
    process.env.PEEBEE_DECODER_NO_MEMFD = '1'; process.env.XDG_RUNTIME_DIR = badRt; process.env.XDG_CACHE_HOME = cacheRoot
    a = await two.open(); await a.fill('Name', USER); await a.fill('Password', PASS); await a.click('Sign in', 'button')
    await a.click('Films', 'button'); await a.click(named('h264.mp4'), 'button'); await a.click('Play', 'button')
    await until('plays via cache fallback', async () => await a.position() > 1.0, 15000)
    assert.ok(existsSync(cached) && readFileSync(cached).equals(orig), 'GUI did not create verified cache file')
    await a.key('Escape'); await a.see('Play', { role: 'button' })
    rmSync(cached)
    await a.click('Play', 'button'); await until('replays after cache deletion', async () => await a.position() > 1.5, 15000)
    assert.ok(existsSync(cached) && readFileSync(cached).equals(orig), 'GUI did not recreate deleted cache file mid-session')
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
    await two.leave(); rmSync(base, { recursive: true, force: true })
  }
})
