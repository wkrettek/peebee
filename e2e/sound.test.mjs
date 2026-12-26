// The sound of our own Linux player, recorded behind the sound server. Runs with e2e/run.sh sound.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RATE, Room, apart, clicks, film, hum, loud, play } from './ear.mjs'

const dir = mkdtempSync(join(tmpdir(), 'sound-')), file = n => join(dir, n)
const within = (all, ms, from = 0) => { const late = apart(...all).filter(m => m.after > from); assert.ok(late.length, 'no sound at all'); assert.deepEqual(late.filter(m => !(Math.abs(m.off) < ms)).map(m => `second ${m.second}: ${m.off.toFixed(0)} ms off, ${m.after.toFixed(0)} ms after the start`), []) }
/// Plays while it is recorded, on a sound server of its own.
const heard = async (what, name, during = async () => {}, first = async () => {}) => {
  const room = await new Room().open()
  try { await first(room); await room.listen(); await room.further(100); const p = play(room, file(name), what); await during(room, p); await p.done; await room.further(200); return { room, p } } finally { room.close() }
}

describe('the sound of our own player', { concurrency: 3 }, () => {
  before(() => { film(file('chirps'), 45); film(file('marks'), 45, true); hum(file('hum'), 45) })
  after(() => rmSync(dir, { recursive: true, force: true }))

  test('APP-34940 sound and picture are together after the start, a jump and a pause', async () => {
    const { room, p } = await heard(['0:at=0.5', '2000:at=20.5', '4000:hold', '4500:go', '6600:end'], 'chirps')
    const marks = room.marks(); assert.deepEqual(marks.map(m => m.second), [1, 2, 21, 22, 23, 24]); within([marks, p], 40)
  })
  test('APP-34940 nothing is heard at a wrong moment while the speakers wake up', async () => {
    // Nobody listened before, so the sound server is as sleepy as at home.
    const room = await new Room().open()
    try { const p = play(room, file('chirps'), ['0:at=0.9', '4500:hold', '8000:go', '10500:end']); await p.at(1); await room.listen(); await p.done; await room.further(200); const marks = room.marks(); assert.ok(marks.length >= 3, `${marks.length} marks`); within([marks, p], 40) } finally { room.close() }
  })
  test('APP-34940 at another speed the sound is together with the picture, and as high as before', async () => {
    const { room, p } = await heard(['0:at=0.5', '800:speed=2', '2300:speed=0.5', '6000:end'], 'marks')
    // A number is said too unclearly for a machine at these speeds, so the nearest second counts.
    const marks = room.tones(p.fast).map(m => ({ ...m, second: Math.round(p.shown(m.at) - .03) })); assert.ok(marks.length >= 6, `${marks.length} marks`); within([marks, p], 40)
    const x = room.heard(), from = Math.round((p.began() + 3.5e9 - room.zero) / 1e9 * RATE), power = hz => { let a = 0, b = 0; for (let i = 0; i < RATE / 4; i++) { a += x[from + i] * Math.cos(2 * Math.PI * hz * i / RATE); b += x[from + i] * Math.sin(2 * Math.PI * hz * i / RATE) } return a * a + b * b }
    assert.ok(power(220) > 20 * Math.max(power(110), power(440)), 'the tone below is another one')
  })
  test('APP-34941 nothing clicks', async () => {
    const { room, p } = await heard(['0:at=0', '503:hold', '900:go', '1317:at=20', '1809:speed=1.5', '2400:speed=1', '2700:level=0.3', '3003:hold', '3400:at=30', '3711:end'], 'hum')
    assert.deepEqual(clicks(room, p), []); const on = loud(room, p); assert.equal(on.length, 3, JSON.stringify(on))
    for (const [i, end] of [503, 3003, 3711].entries()) assert.ok(on[i][1] - end < 60, `it was still heard ${(on[i][1] - end).toFixed(0)} ms after it should end at ${end}`)
    // The first time it has to find out when the speakers begin. The app does that before anybody presses Play.
    for (const [i, begin] of [0, 900, 3400].entries()) assert.ok(on[i][0] - begin < (i ? 60 : 120), `it began ${(on[i][0] - begin).toFixed(0)} ms late at ${begin}`)
  })
  test('APP-34942 the headphones are unplugged', async () => {
    let other
    const { p } = await heard(['0:at=0.5', '4000:end'], 'chirps', async (room, p) => { await p.at(1000); room.unplug('a') }, async room => { room.speakers('b'); other = room.beside(); await other.listen('b') })
    const marks = other.marks(); assert.ok(marks[0] && (marks[0].at - p.began()) / 1e6 < 3100, 'it did not go on from the others'); within([marks, p], 40)
  })
  test('APP-34942 without any sound server the film goes on', async () => {
    const room = new Room()
    try { const p = play(room, file('chirps'), ['0:at=0', '1500:end']); await p.done; assert.ok(Math.abs(p.lines().at(-1)[1] / 1e6 - 1.5) < .1) } finally { room.close() }
  })
  test('APP-34943 damaged sound hurts nobody', async () => {
    // Oversized samples, NaNs and infinities precede an ordinary quiet signal.
    const b = new Float32Array(4 * RATE * 2); for (let i = 0; i < b.length; i++) { const t = i / 2 / RATE; b[i] = t < 1 ? 1e30 * (i & 2 ? 1 : -1) : t < 2 ? NaN : t < 3 ? (i & 2 ? Infinity : -Infinity) : .1 }
    writeFileSync(file('hurt'), Buffer.from(b.buffer)); const { room, p } = await heard(['0:at=0', '0:level=0.25', '3700:end'], 'hurt'), x = room.heard()
    assert.ok(x.every(v => Math.abs(v) <= 1), 'too loud, or not a number')
    const at = s => Math.round((p.began() + s * 1e9 - room.zero) / 1e9 * RATE)
    const oversized = x.slice(at(.2), at(.8))
    assert.ok(oversized.some(v => Math.abs(v) >= .249), 'the oversized samples were not heard')
    assert.ok(oversized.every(v => Math.abs(v) <= .251), 'damaged sound exceeded the selected volume')
    assert.ok(x.slice(at(1.1), at(1.9)).every(v => v === 0), 'what is not a number is heard'); assert.ok(Math.abs(x[at(3.5)] - .025) < .001, 'what comes after it is wrong')
  })
})
