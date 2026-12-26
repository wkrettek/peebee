// The pictures of our own Linux player, as they are on the screen. Runs with e2e/run.sh player.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { Api, PASS, USER, addLibrary, finishSetup, scan, sleep, until } from './lib.mjs'
import { Person } from './clients.mjs'
import { Eye } from './eye.mjs'
import { due, film, key, truth } from './films.mjs'
import { Server } from './server.mjs'

// As long as it has to be asked for.
process.env.PEEBEE_OWN_PLAYER ??= '1'
const FILMS = ['h264.mp4', 'opengop.mkv', 'record.ts', 'vfr.mkv'], named = f => f.replace('.', ' '), dir = mkdtempSync(join(tmpdir(), 'player-'))
let server, person, app, eye
before(async () => {
  for (const f of FILMS) { mkdirSync(join(dir, named(f))); symlinkSync(film(f), join(dir, named(f), named(f) + extname(f))) }
  mkdirSync(join(dir, 'screen recording')); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', film('h264.mp4'), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p', '-c:a', 'copy', join(dir, 'screen recording/screen recording.mkv')])
  server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('player'); await addLibrary(api, 'Films', 'movies', dir)
  await scan(api, 'the films', async () => (await api.movies()).Items.filter(i => i.RunTimeTicks).length === FILMS.length + 1)
  person = new Person(server.url); app = await person.open(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.click('Films', 'button'); await app.see(named(FILMS[0]), { role: 'button' })
  eye = await Eye.open(app.display); eye.tell('watch 0 0 1280 720')
}, { timeout: 120000 })
after(async () => { eye?.close(); await person?.leave(); await server?.close(); rmSync(dir, { recursive: true, force: true }) })

/// Opens a film, does something in it, and goes back to the list.
const watching = async (name, what) => {
  await app.click(named(name), 'button'); eye.seen.length = 0; await app.click('Play', 'button'); await until('the first picture', () => eye.seen.some(s => s.top >= 0), 5000)
  try { await what(truth(name)) } finally { await app.key('Escape'); if (!(await app.find('Play', 'button'))) await app.key('Escape'); await app.click('Back', 'button'); await app.see('Films', { role: 'heading' }) }
}
/// Stops at the film's very start.
const rest = async () => {
  const n = eye.seen.length; await sleep(300) // sleep: long enough to see whether it plays
  if (eye.seen.length > n + 2) await eye.press('key space'); await eye.press('key Left'); await eye.press('key Left'); await eye.still(300)
}
/// The slider's place for a time, and the time that a dot of it is.
const slider = async to => {
  if (!(await app.find('Position'))) { eye.tell('move 640 300', 'move 660 310'); await app.see('Position') }
  // The knob's middle stays half its width inside.
  const b = await app.see('Position'), long = 20, from = b.x + 7, wide = b.w - 14, x = Math.round(from + wide * to / long); return { x, y: Math.round(b.y + b.h / 2), to: (x - from) / wide * long, dot: long / wide }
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
    const { x, y, to, dot } = await slider(13.3); await jump([`move ${x} ${y}`, 'click'], to, dot); await jump(['key Left'], to - 10, dot)
  }))
}

test('APP-3495 a film that it can\'t show plays converted', { timeout: 30000 }, async () => {
  await app.click('screen recording', 'button'); eye.seen.length = 0; await app.click('Play', 'button')
  await until('pictures, one after another', () => new Set(eye.seen.filter(s => s.top >= 0).map(s => s.top)).size > 10, 10000)
  await app.key('Escape'); await app.see('Play', { role: 'button' }); await app.click('Back', 'button'); await app.see('Films', { role: 'heading' })
})

test('APP-3491 of many jumps in a hurry the last one counts', { timeout: 30000 }, () => watching('record.ts', async t => {
  await rest(); const places = []; for (const s of [17, 3, 12, 6, 18, 1, 9, 15, 4, 11, 2, 14.2]) places.push(await slider(s))
  const n = eye.presses.length; for (const { x, y } of places) { eye.tell(`move ${x} ${y}`, 'click'); await sleep(15) } // sleep: a very quick hand
  await until('the presses', () => eye.presses.length === n + places.length, 2000); const at = eye.presses.at(-1), { to, dot } = places.at(-1); await eye.still(300)
  // The one before may still be on its way when the last press comes. After the first right one there is no other.
  const right = numbers => numbers.filter(s => s.t > at && s.top >= 0), after_ = right(eye.seen), end = t.numbers[due(t.times, to + dot)], start = t.numbers[key(t.keys, due(t.times, to - dot))]
  const first = after_.findIndex(s => s.top >= start && s.top <= end); assert.ok(first >= 0, 'the last place never came'); only(t, after_.slice(first), to, dot); assert.ok(after_.at(-1).t - at < 1000, 'it took over a second')
}))
