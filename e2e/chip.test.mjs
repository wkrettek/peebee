// The check of the graphics chip, with a false driver, because no test has a real chip: e2e/run.sh chip
// It says nothing about how a real one does. That is what the check itself is for.
import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Person } from './clients.mjs'
import { Api, PASS, USER, addLibrary, finishSetup, scan, until } from './lib.mjs'
import { Server } from './server.mjs'

const root = fileURLToPath(new URL('..', import.meta.url)), build = join(root, 'build'), driver = join(build, 'false_drv_video.so'); let films
const KINDS = ['H.264 1080p', 'H.264 1080i, as on television', 'HEVC 1080p', 'HEVC 4K, 10 bits', 'VP9 1080p', 'AV1 1080p, 10 bits']
/// What it says of each film, by its name, and the last line, with the driver in this mood. Without one there is no chip.
const check = (mood, { folder = films, patience = 700 } = {}) => {
  const env = { PATH: process.env.PATH, PEEBEE_CHIP_PATIENCE: `${patience}`, ...mood ? { LD_PRELOAD: driver, LIBVA_DRIVERS_PATH: build, LIBVA_DRIVER_NAME: 'false', FALSE_RAW: films, FALSE_CHIP: mood } : {} }
  const begun = performance.now(), r = spawnSync(join(build, 'peebee-client'), ['--check-chip', folder, '/dev/null'], { env, encoding: 'utf8', timeout: 30000 }), chip = {}, processor = {}; let film
  for (const l of r.stdout.split('\n')) { if (KINDS.includes(l)) film = l; else if (/^ {2}chip/.test(l)) chip[film] = l.slice(12); else if (/^ {2}processor/.test(l)) processor[film] = l.slice(12) }
  return { code: r.status, out: r.stdout, err: r.stderr, chip: KINDS.map(k => chip[k]), processor: KINDS.map(k => processor[k]), last: r.stdout.trim().split('\n').at(-1), took: performance.now() - begun }
}
const every = (list, how) => list.forEach((l, i) => assert.match(l ?? '', how, KINDS[i]))

describe('the check of the graphics chip', { concurrency: false }, () => {
  before(() => { films = mkdtempSync(join(tmpdir(), 'chip-')); execFileSync('node', [join(root, 'clients/film/chip/films.mjs'), films, '--small']) })
  after(() => rmSync(films, { recursive: true, force: true }))
  test('APP-3500 a chip that does everything right, and none', () => {
    const r = check('right'); every(r.chip, /all right$/); every(r.processor, /all right$/); assert.deepEqual([r.code, r.last, r.err], [0, 'Chip 1: 6 of 6 kinds of film right', ''])
    const none = check(null); assert.equal(none.code, 1); assert.match(none.out, /^No chip that can be used for films was found\.$/m); every(none.processor, /all right$/); assert.ok(none.chip.every(l => l === undefined))
    // It is meant to be sent to others.
    for (const { out } of [r, none]) assert.doesNotMatch(out, new RegExp(`${films}|/home|/root|/dev|/tmp|${process.env.USER || 'no user'}|${execFileSync('hostname', { encoding: 'utf8' }).trim()}`))
  })
  test('APP-3501 a driver that lies is found out', () => {
    // One dot in one picture of 72, by the least that there is.
    const lie = check('lie:30'); every(lie.chip, /WRONG: 1 of 75$/); const swap = check('swap:47'); every(swap.chip, /WRONG: 2 of 75$/)
    for (const r of [lie, swap]) { assert.equal(r.code, 1); assert.match(r.last, /0 of 6 kinds of film right, and some wrong or broken\. Peebee wouldn't use it$/); every(r.processor, /all right$/) }
  })
  test('APP-3502 a driver that fails, crashes or hangs, at the start and in the middle', () => {
    for (const [mood, says] of [['nostart', /^Chip 1: can't be used, the driver doesn't start: .*HW busy now/m], ['crashstart', /^Chip 1: can't be used, it crashes$/m], ['hangstart', /^Chip 1: can't be used, it hangs$/m]]) { const r = check(mood); assert.match(r.out, says); assert.equal(r.code, 1); every(r.processor, /all right$/) }
    for (const mood of ['nothing', 'notake']) { const r = check(mood); every(r.chip, /^can't: /); assert.deepEqual([r.code, r.last], [1, 'Chip 1: 0 of 6 kinds of film right, it can\'t decode any']) }
    for (const [mood, says] of [['fail:0', /^(can't|BROKEN): /], ['fail:20', /^BROKEN: it stops in the middle.*, after \d+ pictures$/], ['unfetched:20', /^BROKEN: the picture can't be fetched from the chip.*, after 20 pictures$/], ['crash:20', /^BROKEN: it crashes$/], ['exit:20', /^BROKEN: it ends without a word$/]]) { const r = check(mood); every(r.chip, says); assert.equal(r.code, 1, mood); every(r.processor, /all right$/) }
    // It isn't asked again, because that may take the whole screen along.
    const hung = check('hang:20'); assert.equal(hung.chip[0], 'BROKEN: it hangs'); every(hung.chip.slice(1), /^not tried, because it hung$/); every(hung.processor, /all right$/); assert.equal(hung.code, 1); assert.ok(hung.took < 6000, `${hung.took} ms`)
  })
  test('APP-3503 films that are missing or damaged', () => {
    const at = join(films, 'some'); mkdirSync(at); assert.equal(check('right', { folder: at }).code, 2); copyFileSync(join(films, 'films.txt'), join(at, 'films.txt')); const none = check('right', { folder: at }); every(none.chip, /^BROKEN: a film is missing$/); assert.equal(none.code, 1)
    for (const f of ['a.mp4', 'b.mkv', 'c.mkv', 'd.mkv', 'e.mkv', 'f.mkv']) { copyFileSync(join(films, f), join(at, f)); truncateSync(join(at, f), 20000) }
    const cut = check('right', { folder: at }); assert.ok(cut.chip.every(l => !/all right/.test(l)), cut.out); assert.equal(cut.code, 1)
    truncateSync(join(at, 'films.txt'), readFileSync(join(at, 'films.txt')).length - 40); assert.doesNotMatch(check('right', { folder: at }).out, /AV1/)
  })
  test('APP-3504 trouble at any moment', () => {
    const seed = +(process.env.SEED ?? Date.now() % 1e9); let n = seed; const below = m => { n = Math.imul(n ^ n >>> 15, 0x2c1b3c6d) + 0x6d2b79f5 | 0; return (n >>> 0) % m }; console.log(`APP-3504 seed ${seed}`)
    for (let i = 0; i < 12; i++) { const mood = `${['lie', 'swap', 'fail', 'unfetched', 'crash', 'exit'][below(6)]}:${1 + below(71)}`, r = check(mood); assert.equal(r.code, 1, `seed ${seed}, ${mood}: ${r.out}`); assert.ok(r.chip.every(l => l && !/all right/.test(l)), `seed ${seed}, ${mood}: ${r.out}`); every(r.processor, /all right$/) }
  })
})

// Through the app's own core, which looks at each picture (clients/tryout). Picture N shows N in 32 cells.
describe('the player with a graphics chip', { concurrency: false }, () => {
  const N = 240, W = 512, H = 64, program = join(build, 'peebee-try'), client = join(build, 'peebee-client'), kinds = { 'h264.mp4': ['-c:v', 'libx264', '-qp', '18', '-bf', '3', '-g', '48'], 'open.mkv': ['-c:v', 'libx264', '-qp', '18', '-bf', '3', '-g', '48', '-x264-params', 'open-gop=1'], 'hevc.mkv': ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'pools=none:frame-threads=1:log-level=error', '-g', '48'], 'av1.mkv': ['-c:v', 'libaom-av1', '-cpu-used', '8', '-crf', '20', '-g', '48'] }
  let dir, helper
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'chip-film-')); helper = join(dir, 'helper'); const raw = Buffer.alloc(N * W * H * 3 / 2, 128), one = W * H * 3 / 2
    for (let i = 0; i < N; i++) {
      for (let y = 0; y < 32; y++) for (let c = 0; c < 32; c++) raw.fill(i >>> (31 - c) & 1 ? 235 : 16, i * one + y * W + c * 16, i * one + y * W + c * 16 + 16)
      // Noise below, so that no two pictures have the same data, which is how the false driver knows them.
      let n = i + 1; for (let k = 32 * W; k < H * W; k++) { n = Math.imul(n, 1103515245) + 12345 | 0; raw[i * one + k] = 64 + (n >>> 25) }
    }
    execFileSync('blood', ['build', 'peebee.tryout.main', '-o', program], { cwd: join(root, 'clients'), stdio: ['ignore', 'ignore', 'inherit'] })
    for (const [name, how] of Object.entries(kinds)) {
      const f = join(dir, name), run = (p, args, input) => execFileSync(p, args, { input, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'ignore'] })
      run('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`, '-r', '24', '-i', '-', ...how, '-pix_fmt', 'yuv420p', f], raw)
      const { frames, format } = JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'frame=best_effort_timestamp_time:format=start_time', '-of', 'json', f])); writeFileSync(`${f}.times`, [format.start_time, ...frames.map(x => x.best_effort_timestamp_time)].map(t => Math.round(t * 1e6)).join('\n'))
      const sums = run('ffmpeg', ['-v', 'error', '-i', f, '-fps_mode', 'passthrough', '-f', 'framemd5', '-']).split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split(',').at(-1).trim())
      // The false driver has one file for each decoder and width, so each film has its turn.
      mkdirSync(join(dir, `of-${name}`)); run('ffmpeg', ['-v', 'error', '-y', '-i', f, '-fps_mode', 'passthrough', '-pix_fmt', 'nv12', '-f', 'rawvideo', join(dir, `of-${name}`, `${name.startsWith('open') ? 'h264' : name.split('.')[0]}-${W}.raw`)])
      writeFileSync(join(dir, 'films.txt'), `film|${name}|${name}|${W}|${H}|8|${N}\n${sums.join('\n')}\n`)
      const said = spawnSync(join(build, 'peebee-client'), ['--check-chip', dir, '/dev/null'], { encoding: 'utf8', env: { PATH: process.env.PATH, LD_PRELOAD: driver, LIBVA_DRIVERS_PATH: build, LIBVA_DRIVER_NAME: 'false', FALSE_RAW: join(dir, `of-${name}`), FALSE_KNOWN: join(dir, `of-${name}`, 'known'), FALSE_CHIP: 'right' } }).stdout; assert.match(said, /Chip 1: 1 of 1 kinds of film right/, said)
    }
  })
  before(() => {
    execFileSync('cc', ['-std=gnu11', '-O1', '-pthread', join(root, 'clients/film/try/pressure.c'), '-o', join(dir, 'pressure')])
    execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'h264.mp4'), '-c', 'copy', join(dir, 'record.ts')])
    execFileSync('ffmpeg', ['-v', 'error', '-i', join(dir, 'h264.mp4'), '-f', 'lavfi', '-i', 'sine=300:r=48000:d=10', '-c:v', 'copy', '-c:a', 'aac', '-bsf:a', 'noise=amount=2', join(dir, 'noise.mp4')])
  })
  after(() => process.env.KEEP ? console.log(dir) : rmSync(dir, { recursive: true, force: true }))
  /// Random jumps with the driver in this mood. `fetched` is how many pictures the driver gave, which it writes down itself.
  // As the app does it: the chip gets one try for each film, and after that it is the plain helper.
  const start = (name, mood) => {
    const at = join(dir, `of-${name}`), used = join(at, 'used'); rmSync(used, { force: true })
    writeFileSync(helper, `#!/bin/sh\n[ ! -e '${at}/started' ] || exec '${client}' --decode\n: > '${at}/started'\nLD_PRELOAD='${driver}' LIBVA_DRIVERS_PATH='${build}' LIBVA_DRIVER_NAME=false FALSE_RAW='${at}' FALSE_KNOWN='${at}/known' FALSE_USED='${used}' FALSE_CHIP='${mood}' PEEBEE_CHIP=/dev/null exec '${client}' --decode --chip\n`, { mode: 0o755 }); rmSync(join(at, 'started'), { force: true })
    return () => existsSync(used) ? readFileSync(used, 'latin1') : ''
  }
  const jumps = (name, mood, args = '') => {
    const fetched = start(name, mood), r = spawnSync(program, [join(dir, name), '--helper', helper, '--times', join(dir, `${name}.times`), '--jumps', args ? '200' : '40', '--seed', '7', ...args.split(' ').filter(Boolean)], { encoding: 'utf8', timeout: 60000 })
    return { code: r.status, said: r.stdout + r.stderr, fetched: fetched() }
  }
  /// Plays it from the first picture to the last. Each has to be the next one. Gives how many the chip gave.
  const through = (name, mood) => {
    const fetched = start(['record.ts', 'noise.mp4'].includes(name) ? 'h264.mp4' : name, mood), r = spawnSync(join(dir, 'pressure'), [helper, join(dir, name), 'through'], { encoding: 'utf8', timeout: 30000 })
    assert.equal(r.status, 0, `${name}, ${mood}: ${r.stderr}`); return fetched().length
  }
  test('APP-3505 jumps with pictures from the chip', () => {
    for (const name of Object.keys(kinds)) { const r = jumps(name, 'right', '--press 2 --hurry 30'); assert.equal(r.code, 0, `${name}: ${r.said}`); assert.ok(r.fetched.length >= 100, `${name}: only ${r.fetched.length} pictures came from the chip`) }
    // In noise.mp4 the sound is damaged, which is no reason to give up the chip.
    for (const name of [...Object.keys(kinds), 'record.ts', 'noise.mp4']) assert.equal(through(name, 'right'), N, name)
  })
  test('APP-3506 the processor takes over when the chip fails, and nobody notices', () => {
    for (const name of Object.keys(kinds)) for (const mood of ['nostart', 'nothing', 'notake', 'fail:0', 'fail:300', 'unfetched:0', 'unfetched:20']) { const r = jumps(name, mood); assert.equal(r.code, 0, `${name}, ${mood}: ${r.said}`); assert.ok(r.fetched.length <= 40, `${name}, ${mood}: ${r.fetched.length} from the chip`); assert.match(r.said, /, 1 helpers,/) }
    // (Each jump may fetch two pictures, the nearest keyframe first, and there are 40 jumps.)
    // While it plays, in the middle of a group of pictures too.
    for (const name of [...Object.keys(kinds), 'record.ts']) for (const mood of ['fail:0', 'fail:77', 'fail:150', 'unfetched:0', 'unfetched:1', 'unfetched:140']) { const n = through(name, mood); assert.ok(n <= +mood.split(':')[1], `${name}, ${mood}: ${n}`) }
  })
  test('APP-3507 a driver that crashes, ends or hangs costs one helper, and no jump', () => {
    for (const name of Object.keys(kinds)) for (const mood of ['crashstart', 'crash:0', 'crash:300', 'exit:100', 'hang:100']) { const r = jumps(name, mood); assert.equal(r.code, 0, `${name}, ${mood}: ${r.said}`); assert.match(r.said, /, 2 helpers,/) }
  })
  // The whole app, with the false driver beside it.
  test('APP-1360 APP-1361 APP-1362 the app takes the chip by itself, and the processor if somebody wants that or the driver fails', { timeout: 120000 }, async () => {
    const own = join(dir, 'app'), at = join(dir, 'of-h264.mp4'), used = join(at, 'used'), films = join(dir, 'films'), chipWrap = join(own, 'chip-decoder'); mkdirSync(own); mkdirSync(join(films, 'Chip'), { recursive: true }); copyFileSync(join(dir, 'h264.mp4'), join(films, 'Chip/Chip.mp4'))
    const driven = mood => { rmSync(used, { force: true }); writeFileSync(chipWrap, mood === 'missing' ? '#!/bin/sh\nexit 127\n' : `#!/bin/sh\nLD_PRELOAD='${driver}' LIBVA_DRIVERS_PATH='${build}' LIBVA_DRIVER_NAME=false FALSE_RAW='${at}' FALSE_KNOWN='${at}/known' FALSE_USED='${used}' FALSE_CHIP='${mood}' PEEBEE_CHIP=/dev/null exec '${client}' --decode --chip\n`); chmodSync(chipWrap, 0o755) }
    const from = () => existsSync(used) ? readFileSync(used).length : 0, was = process.env.PEEBEE_DECODER_CHIP; process.env.PEEBEE_DECODER_CHIP = chipWrap; driven('right')
    const server = await Server.fresh(), person = new Person(server.url); let app
    try {
      await finishSetup(server.url); const api = await new Api(server.url).as('chip'); await addLibrary(api, 'Films', 'movies', films); await scan(api, 'the film', async () => (await api.movies()).Items.some(i => i.RunTimeTicks))
      app = await person.open(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button'); let ticked = false
      /// Plays the film, and gives what a report says of it.
      const says = async () => {
        await app.click('Films', 'button'); await app.click('Chip', 'button'); await app.click('Play', 'button'); await until('the film', async () => await app.position() > 1.5, 15000)
        await app.key('Left'); const told = async () => (await app.controls()).map(c => c.name ?? '').find(n => n.startsWith('Decoded by: ')); await app.see('Quality', { role: 'button' }); assert.equal(await told(), undefined, 'only in the menu')
        await app.click('Quality', 'button'); const line = await until('what decodes it', told, 5000); await app.click('Quality', 'button')
        await app.key('F8'); await app.see('Send', { role: 'button' }); if (!ticked) await app.click('Add anonymous technical details'); ticked = true
        await app.click('Show what is sent', 'button'); const l = await until('what is sent', async () => (await app.controls()).map(c => c.name ?? '').join(' ').match(/Decoded by: [^\n]*/)?.[0], 5000)
        await app.click('Cancel', 'button'); await app.key('Escape'); await app.see('Play', { role: 'button' }); await app.click('Back', 'button'); await app.click('Back', 'button'); assert.ok(l.startsWith(line), `${line} in the player, ${l} in the report`); return l
      }
      const choose = async to => { await app.click('Settings', 'button'); while (!await app.find(to)) await app.click('Video decoding', 'button'); await app.click('Back', 'button') }
      assert.match(await says(), /^Decoded by: graphics chip/); assert.ok(from() > 20, `${from()} pictures from the chip`)
      await choose('Processor'); rmSync(used); assert.match(await says(), /^Decoded by: processor(?!,)/); assert.equal(from(), 0)
      // It is remembered.
      app = await person.reopen(); assert.match(await says(), /^Decoded by: processor(?!,)/); assert.equal(from(), 0)
      await choose('Automatic'); for (const mood of ['crash:20', 'missing']) { driven(mood); app = await person.reopen(); assert.match(await says(), /^Decoded by: processor, the driver .* failed or is missing/, mood) }
      // A driver that failed isn't asked again before the app starts anew, whatever somebody chooses.
      driven('right'); await choose('Processor'); await choose('Graphics chip'); assert.match(await says(), /^Decoded by: processor, the driver/); assert.equal(from(), 0)
      driven('nothing'); app = await person.reopen(); assert.match(await says(), /^Decoded by: processor, no graphics chip here can/)
    } finally { process.env.PEEBEE_DECODER_CHIP = was ?? ''; if (was === undefined) delete process.env.PEEBEE_DECODER_CHIP; await person.leave(); await server.close() }
  })
  test('APP-3508 a driver can start nothing, reach nothing and change no file', () => { const r = jumps('h264.mp4', 'escape:50'); assert.equal(r.code, 0, r.said); assert.equal(r.fetched.replaceAll('.', ''), '!'); assert.ok(!existsSync(join(dir, 'of-h264.mp4/escaped'))) })
  test('APP-1360 embedded decoder cache-file fallback handles unusable dir, corrupted file, and mid-session deletion', { timeout: 90000 }, async () => {
    const base = mkdtempSync(join(tmpdir(), 'cache-fb-'))
    const badRt = join(base, 'rt-bad'), cacheRoot = join(base, 'cache'), cacheDir = join(cacheRoot, 'peebee'), films = join(base, 'films')
    mkdirSync(join(badRt, 'peebee'), { recursive: true }); chmodSync(join(badRt, 'peebee'), 0o770)
    mkdirSync(cacheRoot, { recursive: true }); mkdirSync(join(films, 'Fallback'), { recursive: true }); copyFileSync(join(dir, 'h264.mp4'), join(films, 'Fallback/Fallback.mp4'))
    const fbEnv = { ...process.env, PEEBEE_DECODER_NO_MEMFD: '1', XDG_RUNTIME_DIR: badRt, XDG_CACHE_HOME: cacheRoot, HOME: base }
    const saved = Object.fromEntries(['PEEBEE_DECODER_NO_MEMFD', 'XDG_RUNTIME_DIR', 'XDG_CACHE_HOME'].map(k => [k, process.env[k]]))
    const server = await Server.fresh(), person = new Person(server.url); let app
    try {
      // 1. CLI exec_embedded fallback: skip group-writable XDG_RUNTIME_DIR/peebee, extract 0500 into XDG_CACHE_HOME/peebee.
      const k1 = spawnSync(client, ['--kinds'], { env: fbEnv, encoding: 'utf8', timeout: 15000 })
      assert.equal(k1.status, 0, k1.stderr); assert.ok(JSON.parse(k1.stdout).video.includes('h264'))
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
      // 3. Real peebee-client GUI start_embedded -> spawn_from_cache + mid-session deletion & corruption recovery.
      rmSync(cached)
      process.env.PEEBEE_DECODER_NO_MEMFD = '1'; process.env.XDG_RUNTIME_DIR = badRt; process.env.XDG_CACHE_HOME = cacheRoot
      await finishSetup(server.url); const api = await new Api(server.url).as('fb'); await addLibrary(api, 'Films', 'movies', films); await scan(api, 'the film', async () => (await api.movies()).Items.some(i => i.RunTimeTicks))
      app = await person.open(); await app.fill('Name', USER); await app.fill('Password', PASS); await app.click('Sign in', 'button')
      await app.click('Films', 'button'); await app.click('Fallback', 'button'); await app.click('Play', 'button')
      await until('plays via cache fallback', async () => await app.position() > 1.0, 15000)
      assert.ok(existsSync(cached) && readFileSync(cached).equals(orig), 'GUI did not create verified cache file')
      await app.key('Escape'); await app.see('Play', { role: 'button' })
      // Delete the cached file while the GUI stays open, then play again: must recreate and succeed in the same session.
      rmSync(cached)
      await app.click('Play', 'button'); await until('replays after cache deletion', async () => await app.position() > 1.5, 15000)
      assert.ok(existsSync(cached) && readFileSync(cached).equals(orig), 'GUI did not recreate deleted cache file mid-session')
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
      await person.leave(); await server.close(); rmSync(base, { recursive: true, force: true })
    }
  })
})
