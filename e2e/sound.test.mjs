// The sound of our own Linux player, recorded behind the sound server. Runs with e2e/run.sh sound.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { RATE, Room, apart, clicks, film, hum, loud, play, sleep } from './ear.mjs'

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
    // The pause comes after the fifth second has said its number, which takes until 4600.
    const room = await new Room().open()
    try { const p = play(room, file('chirps'), ['0:at=0.9', '4700:hold', '8000:go', '10300:end']); await p.at(1); await room.listen(); await p.done; await room.further(200); const marks = room.marks(); assert.ok(marks.length >= 3, `${marks.length} marks`); assert.ok(marks.some(m => (m.at - p.began()) / 1e6 > 8000), 'nothing is heard after the pause'); within([marks, p], 40) } finally { room.close() }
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
    const commands = Array.from({ length: 20 }, (_, i) => (500 + 257 * i) + ':speed=' + (i % 2 ? 1 : 1.5))
    console.log('EXTRA SPEED CHANGES')
    const extra = await heard(['0:at=0', ...commands, '5700:end'], 'hum')
    assert.deepEqual(clicks(extra.room, extra.p), [])
  })
  test('APP-34942 the headphones are unplugged', async () => {
    let other
    const { p } = await heard(['0:at=0.5', '4000:end'], 'chirps', async (room, p) => { await p.at(1000); room.unplug('a') }, async room => { room.speakers('b'); other = room.beside(); await other.listen('b') })
    const marks = other.marks(); assert.ok(marks[0] && (marks[0].at - p.began()) / 1e6 < 3100, 'it did not go on from the others'); within([marks, p], 40)
  })
  test('APP-34946 without a sound server it goes to the sound card', async () => {
    // ALSA's card is the room, so that it can be recorded. The app itself finds no sound server.
    const room = await new Room().open()
    try {
      await room.listen(); const p = play(room.card(), file('chirps'), ['0:at=0.5', '1200:at=20.9', '1900:hold', '2200:go', '4300:end'])
      // sleep: how long the app stands still.
      await p.at(3200); p.p.kill('SIGSTOP'); await sleep(200); p.p.kill('SIGCONT'); await p.done; await room.further(200)
      const marks = room.marks(); assert.deepEqual(marks.map(m => m.second), [1, 21, 22, 23]); within([marks, p], 40)
    } finally { room.close() }
  })
  test('APP-34946 ALSA can use an integer-only default PCM', async () => {
    const conf = file('card.conf'), out = file('card.raw'), probe = file('card')
    writeFileSync(conf, `</usr/share/alsa/alsa.conf>
pcm.capture {
  type file
  slave.pcm "null"
  file "${out}"
  format "raw"
}
pcm.!default {
  type rate
  slave { pcm "capture" rate 48000 format S16_LE }
}
`)
    const source = join(import.meta.dirname, '../clients/sound')
    // The other tests time their pauses while this probe builds.
    const run = promisify(execFile)
    await run(process.env.CC ?? 'cc', ['-std=c17', '-O2', '-o', probe, join(source, 'alsa.c'), join(source, 'try/card.c')])
    await run(probe, { env: { ...process.env, ALSA_CONFIG_PATH: conf }, timeout: 5000 })
    const heard = readFileSync(out)
    assert.ok(heard.length >= 128, 'the device recorded no PCM')
    for (let i = heard.length - 128; i < heard.length; i += 2) {
      assert.ok(Math.abs(heard.readInt16LE(i) - 8192) < 4, 'the device got the wrong level after conversion')
    }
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

// The helper gives the sound, and `clients/film/try/hear.c` plays the app's part. clients/build.sh native makes the helper.
const HELPER = process.env.PEEBEE_DECODER ?? process.env.PEEBEE_FILM ?? join(import.meta.dirname, '../build/peebee-client')
describe('the sound that comes out of a film', { concurrency: 2, skip: !existsSync(HELPER) && 'run clients/build.sh native first' }, () => {
  const films = mkdtempSync(join(tmpdir(), 'heard-')), at = n => join(films, n), ffmpeg = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a], { maxBuffer: 1 << 30 })
  const PICTURE = ['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=30'], SOUND = () => ['-f', 'f32le', '-ar', '48000', '-ac', '2', '-t', '30', '-i', at('chirps')], CODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '96']
  const left = b => { const all = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); return Float32Array.from({ length: all.length / 2 }, (_, i) => all[2 * i]) }
  // How far each second's chirp is from its place, in milliseconds, if the sound begins at `from`.
  const places = (x, from) => Object.assign(Object.create(Room.prototype), { zero: 0, heard: () => x }).marks().map(m => ({ second: m.second, off: from + m.at / 1e6 - m.second * 1000 }))
  const hear = (name, seconds, ...what) => {
    const out = at(`${name}.out`), said = execFileSync(at('hear'), [HELPER, at(name), out, `${seconds}`, ...what.map(String)], { encoding: 'utf8', timeout: 60000 }); assert.match(said, /exit 0\n$/)
    return said.split('\n').filter(l => l.startsWith('sound')).map((l, i) => { const [, picture, from, frames, holes, , blocks] = l.split(' ').map(Number); return { picture, from, frames, holes, blocks, sound: left(readFileSync(`${out}.${i}`)) } })
  }
  before(() => { film(at('chirps'), 45); execFileSync(process.env.CC ?? 'cc', ['-std=c17', '-O2', '-o', at('hear'), join(import.meta.dirname, '../clients/film/try/hear.c')]) })
  after(() => rmSync(films, { recursive: true, force: true }))
  const KINDS = { 'aac.mp4': ['aac'], 'eac3.mp4': ['eac3', '-ac', '6'], 'alac.mp4': ['alac'], 'low.mp4': ['aac', '-ar', '44100', '-ac', '1'], 'aac.mkv': ['aac'], 'ac3.mkv': ['ac3', '-ac', '6'], 'dts.mkv': ['dca', '-strict', '-2', '-ac', '6'],
    'truehd.mkv': ['truehd', '-strict', '-2'], 'opus.mkv': ['libopus'], 'vorbis.mkv': ['libvorbis'], 'flac.mkv': ['flac'], 'mp3.avi': ['libmp3lame'], 'aac.ts': ['aac'], 'mp2.ts': ['mp2'],
    'camera.avi': ['adpcm_ima_wav'], 'camera.mov': ['adpcm_ima_qt'], 'tta.mkv': ['tta'] }
  for (const [name, how] of Object.entries(KINDS))
  test(`APP-34944 ${name}`, () => {
    ffmpeg(...PICTURE, ...SOUND(), ...CODE, '-c:a', ...how, at(name))
    // Some containers don't say how late the sound is, so each film is held against what ffmpeg makes of it: how
    // far the sound is from the first picture, which is what people see on the lips.
    const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=start_time', '-of', 'json', at(name)]))
    const usual = places(left(ffmpeg('-copyts', '-i', at(name), '-map', '0:a', '-af', 'aresample=async=1:first_pts=0', '-t', '6', '-ac', '2', '-ar', '48000', '-f', 'f32le', '-')), -1000 * streams[0].start_time)[2].off
    const heard = hear(name, 2.2, 10e6, 20.5e6, 0, 5013000), first = heard[2].picture / 1000
    for (const { picture, from, holes, sound } of heard) {
      assert.ok(from >= picture - 1000 && from - picture < 50000, `picture at ${picture} µs, sound from ${from}`); assert.equal(holes, 0)
      const found = places(sound, from / 1000); assert.ok(found.length >= 1 && found[0].second <= from / 1e6 + 1.01, 'a second is missing'); assert.deepEqual(found.filter(m => !(Math.abs(m.off - first - usual) < 6)), [])
    }
  })
  // Name, how ffmpeg makes it, and whether it has a cover.
  const SONGS = [['song.mp3', ['libmp3lame', '-b:a', '128k']], ['changing.mp3', ['libmp3lame', '-q:a', '4']], ['silent-about-its-length.mp3', ['libmp3lame', '-q:a', '4', '-write_xing', '0']], ['song.flac', ['flac']], ['cover.mp3', ['libmp3lame'], true], ['cover.flac', ['flac'], true]]
  for (const [name, how, cover] of SONGS)
  test(`APP-34956 ${name}`, () => {
    if (cover) ffmpeg('-f', 'lavfi', '-i', 'color=red:s=500x500', '-frames:v', '1', at(`${name}.jpg`))
    const picture = cover ? ['-i', at(`${name}.jpg`), '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic'] : []
    ffmpeg(...SOUND(), ...picture, '-c:a', ...how, at(name))
    const usual = places(left(ffmpeg('-i', at(name), '-map', '0:a', '-ac', '2', '-ar', '48000', '-f', 'f32le', '-')), 0), late = usual[2].off
    for (const [i, { picture, from, holes, sound }] of hear(name, 2.2, 0, 10e6, 20.5e6, 5013000, 28.5e6).entries()) {
      assert.equal(picture, [0, 10e6, 20.5e6, 5013000, 28.5e6][i]); assert.ok(from >= picture - 1000 && from - picture < 50000, `asked for ${picture} µs, sound from ${from}`); assert.equal(holes, 0)
      const found = places(sound, from / 1000); assert.ok(found.length >= 1 && found[0].second <= from / 1e6 + 1.01, 'a second is missing'); assert.deepEqual(found.filter(m => !(Math.abs(m.off - late) < 6)), [])
      if (i === 4) assert.ok(Math.abs(from / 1e6 + sound.length / RATE - 30) < .06, `it ends at ${from / 1e6 + sound.length / RATE} s`)
    }
  })
  test('APP-34955 in a recording the sound needs little reading after a jump', () => {
    ffmpeg(...PICTURE, ...SOUND(), ...CODE, '-b:v', '4M', '-minrate', '4M', '-maxrate', '4M', '-bufsize', '1M', '-x264-params', 'nal-hrd=cbr', '-c:a', 'ac3', at('wide.ts'))
    const heard = hear('wide.ts', 1.2, 10e6, 20.5e6, 5013000, 26e6)
    assert.deepEqual(heard.map(h => [h.holes, h.from - h.picture < 50000]), heard.map(() => [0, true]))
    // 1.5 MiB in blocks of 64 KiB, each asked of the app. It was 2 to 3.25 MiB, and the sound of a film that the server converts came half a second late.
    assert.ok(heard.every(h => h.blocks <= 24), `blocks: ${heard.map(h => h.blocks)}`)
  })
  test('APP-34944 low-rate PCM stays continuous when upsampled', () => {
    const name = 'lowrate.mkv'
    ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=4', '-f', 'lavfi', '-i', 'sine=f=733:r=8000:d=4',
      ...CODE, '-c:a', 'pcm_s16le', at(name))
    const reference = left(ffmpeg('-i', at(name), '-map', '0:a:0', '-ac', '2', '-ar', '48000', '-f', 'f32le', '-'))
    const [{ from, frames, holes, sound }] = hear(name, 5, 0)
    assert.deepEqual([from, frames, holes], [0, 4 * RATE, 0])
    assert.equal(sound.length, reference.length)
    let error = 0, power = 0
    for (let i = 0; i < sound.length; i++) {
      error += (sound[i] - reference[i]) ** 2
      power += reference[i] ** 2
    }
    assert.ok(error < power * 0.0001, `relative RMS error ${Math.sqrt(error / power)}`)
  })
  test('APP-34945 another sound track, and jumps that overtake each other', () => {
    ffmpeg(...PICTURE, ...SOUND(), '-f', 'lavfi', '-i', 'sine=f=700:r=48000:d=30', '-map', '0:v', '-map', '1:a', '-map', '2:a', ...CODE, '-c:a', 'aac', at('two.mkv'))
    const x = [15e6]; let s = 1; const any = n => (s = (s * 1103515245 + 12345) % 2147483648, Math.floor(s / 2147483648 * n))
    for (let i = 0; i < 300; i++) x.push(any(4) ? any(29e6) : `t:${1 + any(2)}`, `w:${any(4) ? any(10) : any(60)}`)
    const all = hear('two.mkv', 1.2, ...x, 't:1', 11.9e6, 't:2'), [chirps, tone] = all.slice(-2)
    assert.deepEqual(places(chirps.sound, chirps.from / 1000).map(m => [m.second, Math.abs(m.off) < 6]), [[12, true]]); assert.ok(Math.abs(tone.from - chirps.from) < 1000); assert.equal(places(tone.sound, 0).length, 0)
    let up = 0; for (let i = 1; i < 48000; i++) if (tone.sound[i] >= 0 && tone.sound[i - 1] < 0) up++; assert.ok(Math.abs(up - 700) < 3, `${up} Hz`)
    assert.ok(all.filter(o => o.frames > 0).length > 100, 'hardly any jump was heard')
  })
})
