// Films whose pictures carry their number, so that a test can tell which picture it sees: 20 cells across, in two
// bands at 18% and 82% of the height. White, black, the number's 16 bits in Gray code, and 2 for checking.
//   node e2e/films.mjs [NAME ...]     makes them, all if none is named, and prints how long each took
// They are kept in $FILMS or /tmp/peebee-films, and each made again when what makes it has changed.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const store = process.env.FILMS ?? join(tmpdir(), 'peebee-films'), CELLS = 20
const run = (p, ...a) => execFileSync(p, a.map(String), { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] }), ff = (...a) => run('ffmpeg', '-nostdin', '-v', 'error', '-y', ...a)
/// The cells of `n` pictures, as a picture of 20 by 1 dots each.
function marks(n) {
  const b = Buffer.alloc(n * CELLS)
  for (let f = 0; f < n; f++) {
    const gray = f ^ f >> 1; let check = 0; b[f * CELLS] = 235; b[f * CELLS + 1] = 16
    for (let i = 0; i < 16; i++) { const v = gray >> 15 - i & 1; check ^= v << (i & 1); b[f * CELLS + 2 + i] = v ? 235 : 16 }
    b[f * CELLS + 18] = check & 1 ? 235 : 16; b[f * CELLS + 19] = check >> 1 ? 235 : 16
  }
  return b
}
/// Encodes `seconds` of something that moves and is noisy, so that it is as much work as a real film.
function encode(out, { size = '640x360', rate = 24, seconds = 20, video, audio = ['-c:a', 'aac'], more = [], leave = '' }) {
  const cells = `${out}.marks`; writeFileSync(cells, marks(Math.round(seconds * rate)))
  const [w, h] = size.split('x').map(Number), band = Math.round(h * 0.04) * 2, y = f => Math.round(h * f - band / 2)
  ff('-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}:d=${seconds},noise=alls=6:allf=t`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${CELLS}x1`, '-framerate', rate, '-i', cells, '-f', 'lavfi', '-i', `sine=300:r=48000:d=${seconds}`,
    '-filter_complex', `[1]scale=${w}:${band}:flags=neighbor,split[a][b];[0][a]overlay=0:${y(0.18)}[c];[c][b]overlay=0:${y(0.82)}${leave},format=yuv420p`, '-map', '2:a', ...video, ...audio, ...more, out)
  rmSync(cells)
}
/// The same film again and again, `times` over. The numbers begin anew each time.
function joined(out, from, times, ...more) {
  const list = `${out}.txt`; writeFileSync(list, `file '${from}'\n`.repeat(times)); ff('-f', 'concat', '-safe', '0', '-i', list, '-map', '0', '-c', 'copy', ...more, out); rmSync(list)
}
const x264 = (preset, keyframe, ...more) => ['-c:v', 'libx264', '-preset', preset, '-g', keyframe, ...more]
/// Keyframes 1 to 10 s apart, as a film's cuts would have them.
const CUTS = Array.from({ length: 4 }, (_, m) => [0, 2, 12, 17, 25, 28, 38, 44, 45, 54].map(s => m * 60 + s)).flat().join()
const real = open => ({ size: '1920x1080', seconds: 240, audio: ['-c:a', 'ac3'], video: x264('veryfast', 240, '-force_key_frames', CUTS, '-sc_threshold', 0, '-profile:v', 'high', '-bf', 3, '-refs', 3, '-b:v', '8M', '-maxrate', '12M', '-bufsize', '16M', '-x264-params', `open-gop=${+open}`) })

/// `make(out, need)` writes one film. `need(NAME)` is another one that it is made from.
export const FILMS = {
  // Small, for tests.
  'h264.mp4': out => encode(out, { video: x264('ultrafast', 48, '-bf', 2) }),
  'opengop.mkv': out => encode(out, { video: x264('veryfast', 48, '-bf', 3, '-x264-params', 'open-gop=1'), audio: ['-c:a', 'ac3'] }),
  'record.ts': out => encode(out, { video: x264('veryfast', 192, '-bf', 2), audio: ['-c:a', 'mp2'] }),
  // Every fifth picture is left out, and the one before it stays for longer.
  'vfr.mkv': out => encode(out, { leave: ",select='not(eq(mod(n,5),3))'", video: ['-fps_mode', 'vfr', ...x264('ultrafast', 48)] }),
  // Longer than a player loads ahead.
  'line.mp4': out => encode(out, { seconds: 90, video: x264('veryfast', 48, '-b:v', '2M', '-minrate', '2M', '-maxrate', '2M', '-bufsize', '2M', '-x264-params', 'nal-hrd=cbr') }),
  // Small and long, to jump about in.
  'long.mp4': out => encode(out, { seconds: 240, video: x264('ultrafast', 96, '-bf', 2) }),
  // As downloaded from the web.
  'long.webm': (out, need) => ff('-i', need('long.mp4'), '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', 8, '-g', 120, '-b:v', '1500k', '-c:a', 'libopus', out),
  // One that our player can't decode, so the server converts it.
  'long.wmv': (out, need) => ff('-i', need('long.mp4'), '-c:v', 'wmv2', '-g', 120, '-b:v', '3M', '-c:a', 'wmav2', out),
  // Large, for measuring. `plain` is easy to decode: no B-pictures, no loop filter. `real` is what films are like.
  'plain.mp4': out => encode(out, { size: '1920x1080', seconds: 240, video: x264('ultrafast', 96, '-b:v', '8M', '-maxrate', '10M', '-bufsize', '20M'), more: ['-movflags', 'faststart'] }),
  'plain.mkv': (out, need) => ff('-i', need('plain.mp4'), '-c:v', 'copy', '-c:a', 'ac3', out),
  'plain.ts': (out, need) => ff('-i', need('plain.mp4'), '-c:v', 'copy', '-c:a', 'mp2', out),
  'plain-long.mkv': (out, need) => joined(out, need('plain.mkv'), 4),
  // As downloaded from the web.
  'small.webm': out => encode(out, { audio: ['-c:a', 'libopus'], video: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '48'] }),
  'vp9.webm': out => encode(out, { size: '1280x720', seconds: 240, audio: ['-c:a', 'libopus'], video: ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-g', '120', '-b:v', '3M'] }),
  // As films in 4K are, though not as large.
  'hevc10.mkv': out => encode(out, { size: '1920x1080', seconds: 240, audio: ['-c:a', 'ac3'], video: ['-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-b:v', '8M', '-x265-params', 'keyint=240:min-keyint=240:scenecut=0:bframes=3:open-gop=0:log-level=error'] }),
  'hevc10-long.mkv': (out, need) => joined(out, need('hevc10.mkv'), 4),
  'real-short.mkv': out => encode(out, real(false)),
  'real.mkv': (out, need) => joined(out, need('real-short.mkv'), 30),
  'real-open.ts': out => encode(out, real(true)),
  'real.ts': (out, need) => joined(out, need('real-open.ts'), 30, '-f', 'mpegts'),
}
/// Changes when what makes this film does, or one that it is made from. Another film in the list changes nothing: all of them take 16 GB.
const made = name => `${FILMS[name]}${[...`${FILMS[name]}`.matchAll(/need\('([^']+)'\)/g)].map(m => made(m[1])).join('')}`
const version = name => createHash('sha256').update([run, ff, marks, encode, joined, x264, CUTS, real, CELLS, made(name)].join('\n')).digest('hex').slice(0, 12)

/// Where the film `name` is. It is made if it isn't there.
export function film(name) {
  if (!FILMS[name]) throw Error(`no film ${name}. There are ${Object.keys(FILMS).join(', ')}.`)
  const dir = join(store, version(name)), at = join(dir, name); if (existsSync(at)) return at
  mkdirSync(dir, { recursive: true }); const part = join(dir, `part-${process.pid}-${name}`); FILMS[name](part, film); renameSync(part, at); return at
}
/// What is in a film, by its packets: `{ times, keys, numbers }`. The picture at place `n` is due `times[n]` seconds after
/// the first one and shows `numbers[n]`. `keys` are the places of the keyframes.
export function truth(name) {
  const at = film(name), kept = `${at}.json`; if (existsSync(kept)) return JSON.parse(readFileSync(kept, 'utf8'))
  const all = run('ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', at).toString().trim().split('\n').map(l => l.split(',')).filter(p => p[0] !== 'N/A').map(([t, f]) => [+t, f.startsWith('K')]).sort((a, b) => a[0] - b[0])
  const numbers = all.map(([t], n) => name.startsWith('vfr') ? Math.round((t - all[0][0]) * 24) : n % (240 * 24))
  const out = { numbers, times: all.map(([t]) => +(t - all[0][0]).toFixed(6)), keys: all.flatMap(([, k], n) => k ? [n] : []) }; writeFileSync(kept, JSON.stringify(out)); return out
}
/// The place of the picture that is due at `t`: the last one that has begun.
export const due = (times, t) => { let a = 0, b = times.length; while (b - a > 1) { const m = a + b >> 1; if (times[m] <= t + 0.001) a = m; else b = m } return a }
/// The place of the keyframe that the picture at place `n` is decoded from.
export const key = (keys, n) => keys.findLast(k => k <= n) ?? 0
/// The numbers that ffmpeg reads in the film's two bands, picture by picture: `[[top, bottom], ...]`.
export function numbers(name, ...more) {
  const band = y => ff(...more, '-i', film(name), '-map', '0:v:0', '-fps_mode', 'passthrough', '-copyts', '-vf', `setpts=N/TB,format=gray,crop=iw:ih*0.04:0:ih*${y - 0.02},scale=${CELLS}:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-')
  const [a, b] = [band(0.18), band(0.82)]; return Array.from({ length: a.length / CELLS }, (_, n) => [read(a, n * CELLS), read(b, n * CELLS)])
}
function read(p, o) {
  if (p[o] - p[o + 1] < 90) return -1
  const m = (p[o] + p[o + 1]) / 2; let n = 0, check = 0; for (let i = 0; i < 16; i++) { const v = +(p[o + 2 + i] > m); n = n * 2 + v; check ^= v << (i & 1) }
  if (+(p[o + 18] > m) !== (check & 1) || +(p[o + 19] > m) !== check >> 1) return -2
  for (let s = 1; s < 16; s <<= 1) n ^= n >> s
  return n
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(FILMS)) {
    const t = Date.now(), at = film(name), { times, keys } = truth(name)
    console.log(`${name.padEnd(15)} ${((Date.now() - t) / 1000).toFixed(1).padStart(6)} s, ${(statSync(at).size / 1e6).toFixed(0).padStart(5)} MB, ${times.length} pictures, ${keys.length} keyframes, ${times.at(-1).toFixed(1)} s long`)
  }
}
