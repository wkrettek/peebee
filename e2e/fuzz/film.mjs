// The core of the Linux player without a window: random jumps, blocks that come late and in any order, helpers that are killed.
//   e2e/run.sh film [--for SECONDS] [--seed N] [--min-jumps-per-film N] [--strict-helper]
// A stand-in helper draws the number that it finds in the film's own bytes, and every picture is looked at (clients/tryout).
// If clients/build.sh native was run, the real helper has to do the same with films of several kinds.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

const root = join(import.meta.dirname, '../..'), program = process.env.PEEBEE_TRY ?? join(root, 'build/peebee-try')
const REAL = resolve(root, process.env.PEEBEE_DECODER ?? process.env.PEEBEE_FILM ?? 'build/peebee-client')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : process.argv[i + 1] }
const minimumArg = option('min-jumps-per-film', '0'), minimum = +minimumArg
const strictHelper = process.argv.includes('--strict-helper')
if (!/^\d+$/.test(minimumArg) || !Number.isSafeInteger(minimum)) throw Error('--min-jumps-per-film needs a nonnegative integer')
if ((minimum || process.env.PEEBEE_DECODER !== undefined || process.env.PEEBEE_FILM !== undefined) && !existsSync(REAL)) throw Error(`missing helper ${REAL}`)
const dir = mkdtempSync(join(tmpdir(), 'film-')), film = join(dir, 'numbers.film'), helper = join(dir, 'numbers')
const seconds = +option('for', '60'); let seed = +option('seed', `${Date.now() % 1e9}`)
if (!process.env.PEEBEE_TRY && !existsSync(join(root, 'clients/pkg/.commit'))) { console.error('run tools/setup.sh clients first'); process.exit(2) }
// What went wrong once, and is tried every time.
const KEPT = [
  // Blocks for later kept out the one that was needed now, and the film stood still.
  '--seed 12 --blocks 1', '--seed 13 --blocks 2 --press 8', '--seed 14 --blocks 3 --press 15', '--seed 21 --blocks 2 --press 3 --kill 2',
  // A rest was counted as a jump, and no helper was ever killed at the 100th.
  '--seed 349 --blocks 4 --kill 100',
]
const h264 = ['-c:v', 'libx264', '-preset', 'fast', '-qp', '18', '-bf', '3']
// Picture N shows N as 32 black and white cells. What is behind the name is what may go wrong.
const FILMS = {
  // APP-60. The bundled library has to decode these without a system codec.
  'hevc.mp4': ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'pools=none:frame-threads=1:log-level=error', '-g', '48'],
  'av1.mkv': ['-c:v', 'libaom-av1', '-cpu-used', '8', '-threads', '2', '-crf', '20', '-g', '48'],
  'plain.mkv': [...h264, '-g', '240'],
  // Black is 0 and white 255, as telephones film.
  'full.mp4': [...h264, '-g', '48', '-pix_fmt', 'yuvj420p'],
  // As large as a real one, 3 Mbit/s, so that it counts how much is read.
  'heavy.mkv': [...h264.filter(a => !/qp|^18$/.test(a)), '-g', '240', '-b:v', '3M', '-minrate', '3M', '-maxrate', '3M', '-bufsize', '3M', '-x264-params', 'nal-hrd=cbr'], 'old.avi': ['-c:v', 'mpeg4', '-q:v', '2', '-g', '96'], 'uneven.mkv': [...h264, '-g', '96', '-vf', "setpts='(N+floor(N/7)*3)/24/TB'", '-fps_mode', 'passthrough'],
  // The keyframe is shown later than the pictures that follow it in the file.
  'open.mp4': [...h264, '-g', '48', '-x264-params', 'open-gop=1'],
  // The sound begins before the picture, so at the start there is no picture yet.
  'late.mp4': [...h264, '-g', '96', '-vf', 'setpts=PTS+0.7/TB', '-fps_mode', 'passthrough'], 'sound.mkv': [...h264, '-g', '96'],
  // The index lies in pieces all over the file.
  'pieces.mp4': [...h264, '-g', '48', '-movflags', 'frag_keyframe+empty_moov'], 'record.ts': [...h264, '-g', '48'], 'damaged.mp4': [...h264, '-g', '48'],
}
const films = []
const make = (name, args) => {
  const f = join(dir, name), n = /^(hevc|av1|gap|wide)/.test(name) ? 240 : 2000, W = 512, H = 16, one = W * H * 3 / 2, raw = Buffer.alloc(n * one, 128)
  for (let i = 0; i < n; i++) for (let y = 0; y < H; y++) for (let c = 0; c < 32; c++) raw.fill(i >>> (31 - c) & 1 ? 235 : 16, i * one + y * W + c * 16, i * one + y * W + c * 16 + 16)
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=80', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`, '-r', '24', '-i', '-', '-map', '1:v', ...(/late|sound|pieces|record/.test(name) ? ['-map', '0:a', '-c:a', 'aac'] : []), ...args, f], { input: raw })
  const { frames, format } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time:format=start_time', '-of', 'json', f], { maxBuffer: 1 << 28 }))
  if (name.startsWith('damaged')) {
    // Holes in the pictures, not in the index: three places of 40 pictures each.
    const { packets } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pos,size', '-of', 'json', f], { maxBuffer: 1 << 28 })), b = readFileSync(f)
    for (const from of [300, 900, 1500]) for (const p of packets.slice(from, from + 40)) if (+p.size > 20) b.fill(0, +p.pos + 12, +p.pos + +p.size - 4)
    writeFileSync(f, b)
  }
  writeFileSync(`${f}.times`, [format.start_time, ...frames.map(x => x.best_effort_timestamp_time)].map(t => Math.round(t * 1e6)).join('\n')); films.push(f)
}
let bad = 0, jumps = 0, last = ''
const go = (args, n, f) => {
  const r = spawnSync(program, [f ?? film, '--helper', f ? REAL : helper, ...(f ? ['--times', `${f}.times`, ...(f.includes('damaged') ? ['--damaged', '1'] : [])] : []), '--jumps', `${n}`, ...args.split(' ')], { encoding: 'utf8', timeout: 120000 }), said = r.error ? 'never ends' : r.stderr.trim()
  last = said
  const every = Number(/--kill (\d+)/.exec(args)?.[1] ?? 0)
  const stops = Number(/Decoder recovery: (\d+) planned stops/.exec(said)?.[1])
  const expectedStops = every ? Math.floor(n / every) : 0
  const starts = Number(/, (\d+) helpers,/.exec(said)?.[1])
  if (r.status === 0 && (!every || stops === expectedStops) && (!strictHelper || starts === expectedStops + 1)) {
    jumps += n
    return true
  }
  bad++
  if (r.status === 0 && every && stops !== expectedStops) console.log(`expected ${expectedStops} planned stops`)
  if (r.status === 0 && strictHelper && starts !== expectedStops + 1)
    console.log(`expected ${expectedStops + 1} helper starts including the initial start`)
  console.log(`${said}\n  build/peebee-try ${f ? basename(f) : 'FILM'} --helper HELPER --jumps ${n} ${args}`)
  return false
}
const choices = seed => {
  let r = seed * 2654435761 >>> 0
  return (...of) => { r = Math.imul(r ^ r >>> 15, 0x2c1b3c6d) >>> 0; return of[r % of.length] }
}
// The tryout always seeks to the start, end and past the end before drawing random targets.
const batchSize = 100, openingJumps = 3
const coverage = new Map()
const randomFilm = (seed, one, n, file) => {
  const args = `--seed ${seed} --blocks ${one(2, 5, 16, 256, 2048)} --hurry ${one(0, 4, 20)} --slow ${one(0, 1000, 3000)} --kill ${one(0, 0, 3)}`
  const f = file ?? one(...films), passed = go(args, n, f)
  if (minimum) {
    const counts = coverage.get(f) ?? { requested: 0, passed: 0 }
    counts.requested += n - openingJumps
    if (passed) counts.passed += n - openingJumps
    coverage.set(f, counts)
  }
}
try {
  if (!process.env.PEEBEE_TRY) execFileSync('blood', ['build', 'peebee.tryout.main', '-o', program], { cwd: join(root, 'clients'), stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync(process.env.CC ?? 'cc', ['-std=c17', '-O2', '-o', helper, join(root, 'clients/film/try/numbers.c')])
  const FRAMES = 345600, b = Buffer.alloc(FRAMES * 64); for (let i = 0; i < FRAMES; i++) { b.fill(i % 251, i * 64, i * 64 + 64); b.writeUInt32LE(i, i * 64) } writeFileSync(film, b)
  if (existsSync(REAL)) {
    const kinds = JSON.parse(execFileSync(REAL, ['--kinds'], { encoding: 'utf8' }))
    for (const codec of ['h264', 'hevc', 'av1']) if (!kinds.video.includes(codec)) throw Error(`missing video codec ${codec}`)
    for (const decoder of ['libdav1d', 'aac']) if (!kinds.decoders.includes(decoder)) throw Error(`missing decoder ${decoder}`)
  }
  const end = Date.now() + seconds * 1000
  // A quick jump could finish before its timer fired, even on the last jump.
  go('--seed 349 --blocks 4 --kill 1 --to 0', 20)
  for (const k of KEPT) go(k, 2000)
  if (existsSync(REAL)) for (const [name, args] of Object.entries(FILMS)) { make(name, args); const n = bad; go('--seed 1 --blocks 16', 300, films.at(-1)); if (!/damaged/.test(name)) { const said = last; go('--seed 2 --blocks 16 --follow 60', 40, films.at(-1)); last = said } if (bad === n && +/(\d+) blocks/.exec(last)[1] > 400) { bad++; console.log(`${name} reads too much: ${last}`) } else if (bad === n) console.log(`${name.padEnd(12)} ${last.replace(/^.*?helpers, /, '').replace(/ for 10 jumps.*/, ' for 10 jumps')}`) }
  else console.log('without the real helper: clients/build.sh native makes it')
  if (films.length) {
    // Keep the precise open-GOP seek that used to land on a picture shown too late.
    go('--to 35252535 --blocks 16', 1, join(dir, 'open.mp4'))
    go('--seed 266850610 --blocks 16', 300, join(dir, 'open.mp4'))
    go('--to 0 --blocks 4', 1, join(dir, 'late.mp4'))
    // A long gap can make a disposable B picture far from the goal the exact answer.
    for (const name of ['gap.mkv', 'gap.ts']) {
      make(name, [...h264, '-g', '120', '-x264-params', 'b-adapt=0:b-pyramid=none:scenecut=0',
        '-vf', "setpts='if(lt(N,15),N,N+60)/24/TB'", '-fps_mode', 'passthrough'])
      go('--to 2500000 --blocks 16 --follow 4', 1, films.pop())
    }
    // The window may stop for a while, as when it is resized. The helper has a lot to say then, and must not end (40 Mbit/s).
    make('wide-sound.mkv', ['-t', '10', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '240', ...['b:v', 'minrate', 'maxrate', 'bufsize'].flatMap(a => [`-${a}`, '40M']), '-x264-params', 'nal-hrd=cbr'])
    if (go('--seed 1 --blocks 2048 --follow 30 --pause 2500', 6, films.pop()) && !last.includes(', 1 helpers,')) { bad++; console.log(`the helper ended while the window stood still: ${last}`) }
    const pressure = join(dir, 'pressure')
    execFileSync(process.env.CC ?? 'cc', ['-std=c17', '-O2', '-o', pressure, join(root, 'clients/film/try/pressure.c')])
    const plain = join(dir, 'plain.mkv'), indexed = join(dir, 'indexed.mkv'), unsupported = join(dir, 'unsupported')
    for (const trial of ['late', 'room', 'large-room', 'follow', 'key']) execFileSync(pressure, [REAL, plain, trial], { timeout: 15000 })
    const avi = join(dir, 'start.avi'), turned = join(dir, 'turned.mov')
    const fixture = ['-f', 'lavfi', '-i', 'testsrc2=s=512x16:r=25:d=0.8']
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=25:d=0.8',
      '-c:v', 'mpeg4', '-vtag', 'XVID', '-bf', '2', '-g', '12', avi])
    execFileSync(pressure, [REAL, avi, 'avi-start'], { timeout: 15000 })
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-display_rotation:v:0', '90', '-i', plain,
      '-map', '0:v', '-c', 'copy', turned])
    execFileSync(pressure, [REAL, turned, 'turn'], { timeout: 15000 })
    for (const [trial, top] of [['top', '1'], ['bottom', '0']]) {
      const fields = join(dir, trial + '.ts')
      execFileSync('ffmpeg', ['-v', 'error', '-nostdin', ...fixture, '-c:v', 'mpeg2video', '-flags', '+ilme+ildct', '-top', top, fields])
      execFileSync(pressure, [REAL, fields, trial], { timeout: 15000 })
    }
    make('snap.mkv', [...h264, '-g', '240', '-x264-params', 'scenecut=0'])
    const marks = films.pop()
    execFileSync(pressure, [REAL, marks, 'snap'], { timeout: 15000 })
    const mp4 = join(dir, 'snap.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', marks, '-map', '0:v', '-c:v', 'copy', mp4])
    execFileSync(pressure, [REAL, mp4, 'snap'], { timeout: 15000 })
    execFileSync(pressure, [REAL, plain, 'threads'], { timeout: 15000 })
    execFileSync(pressure, [REAL, join(dir, 'full.mp4'), 'full'], { timeout: 15000 })
    // Ten-bit samples occupy two bytes. Check both chroma planes and the drawn number.
    const deep = join(dir, 'main10.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', plain, '-frames:v', '48', '-pix_fmt', 'yuv420p10le',
      '-c:v', 'libx265', '-x265-params', 'pools=none:frame-threads=1:log-level=error', deep])
    execFileSync(pressure, [REAL, deep, 'deep'], { timeout: 15000 })
    // Two seeks with the first near EOF, leaving pictures in the decoder.
    for (const container of ['mp4', 'mkv', 'ts']) {
      const short = join(dir, `short-hevc.${container}`)
      execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=25:d=0.8',
        '-threads:v', '1', '-g', '8', '-c:v', 'libx265', '-preset', 'ultrafast',
        '-x265-params', 'pools=none:frame-threads=1:log-level=error', short])
      execFileSync(pressure, [REAL, short, container === 'mp4' ? 'hevc-mp4' : 'hevc'], { timeout: 15000 })
    }
    writeFileSync(unsupported, Buffer.alloc(4096))
    execFileSync(pressure, [REAL, unsupported, 'unsupported'], { timeout: 15000 })
    // PCM puts the cues and the goal many blocks past the opening read.
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', plain, '-f', 'lavfi', '-i', 'sine=d=80',
      '-c:v', 'copy', '-c:a', 'pcm_s16le', indexed])
    for (const trial of ['index', 'stall']) execFileSync(pressure, [REAL, indexed, trial], { timeout: 15000 })
    go('--seed 350 --blocks 5 --hurry 4 --kill 3', 100, join(dir, 'late.mp4'))
    // One invalid H.264 packet used to stop even a seek to the last good frame.
    make('broken.mp4', [...h264, '-bf', '0', '-g', '48', '-x264-params', 'scenecut=0'])
    const broken = films.pop(), bytes = readFileSync(broken)
    const { packets } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'packet=pos', '-of', 'json', broken]))
    // Clear the length of the first NAL unit in frame 30, leaving the file index intact.
    bytes.writeUInt32BE(0, +packets[30].pos)
    writeFileSync(broken, bytes)
    execFileSync(pressure, [REAL, broken, 'hole'], { timeout: 15000 })
    // Frame 315 in the first damaged group used to show 303 without NEAREST.
    go('--to 13125000 --blocks 4', 1, join(dir, 'damaged.mp4'))
    // A broken H.264 reference made frame 912 look like 908 (seed 1).
    go('--to 38021482 --blocks 16', 1, join(dir, 'damaged.mp4'))
    go('--to 1240000 --blocks 4', 1, broken)
    go('--to 2500000 --blocks 4', 1, broken)
  }
  // The seed gives the mix as well, so one number repeats all of it.
  for (; Date.now() < end; seed++) {
    const one = choices(seed)
    go(`--seed ${seed} --blocks ${one(1, 2, 3, 4, 5, 8, 16, 64)} --press ${one(1, 1, 2, 15)} --hurry ${one(0, 3, 10, 50, 300)} --slow ${one(0, 0, 200, 2000)} --kill ${one(0, 0, 0, 2, 7)}`, 500)
    if (films.length) randomFilm(seed, one, batchSize)
  }
  if (minimum) for (const file of films) {
    // Count every requested batch toward the quota. A failed batch still fails the run.
    for (let requested = coverage.get(file)?.requested ?? 0; requested < minimum; seed++) {
      const n = Math.min(batchSize - openingJumps, minimum - requested)
      randomFilm(seed, choices(seed), n + openingJumps, file)
      requested += n
    }
    const { requested, passed } = coverage.get(file)
    console.log(`${basename(file)}: ${passed}/${requested} random jumps passed`)
  }
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log(`${jumps} jumps without a wrong picture, up to seed ${seed - 1}${bad ? `, and ${bad} runs went wrong` : ''}`)
process.exit(bad ? 1 : 0)
