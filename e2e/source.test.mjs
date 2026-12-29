// Our own player's way to the film's bytes, on a line that goes wrong: e2e/run.sh source
// The same code as in the window fetches, a real helper decodes, and every picture is looked at (clients/tryout). What the
// line did is said by the door (door.mjs), and not by the player.
import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDoor, trouble } from './door.mjs'
import { sleep, until } from './lib.mjs'

const root = fileURLToPath(new URL('..', import.meta.url)), program = process.env.PEEBEE_TRY ?? join(root, 'build/peebee-try'), helper = process.env.PEEBEE_DECODER ?? process.env.PEEBEE_FILM ?? join(root, 'build/peebee-client'); let dir, mp4, mkv, other, front
/// Writes down when each picture of `f` is due.
const timed = f => {
  const { frames, format } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp_time:format=start_time', '-of', 'json', f], { maxBuffer: 1 << 28 })); writeFileSync(`${f}.times`, [format.start_time, ...frames.map(x => x.best_effort_timestamp_time)].map(t => Math.round(t * 1e6)).join('\n'))
}
// Picture N shows N in 32 cells. 3 Mbit/s, so that a jump has something to fetch.
const film = (name, rate, more = ['-x264-params', 'nal-hrd=cbr']) => {
  const f = join(dir, name), N = 1500, W = 512, H = 16, one = W * H * 3 / 2, raw = Buffer.alloc(N * one, 128)
  for (let i = 0; i < N; i++) for (let y = 0; y < H; y++) for (let c = 0; c < 32; c++) raw.fill(i >>> (31 - c) & 1 ? 235 : 16, i * one + y * W + c * 16, i * one + y * W + c * 16 + 16)
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`, '-r', '24', '-i', '-', '-c:v', 'libx264', '-preset', 'fast', '-bf', '3', '-g', '96', '-b:v', rate, '-minrate', rate, '-maxrate', rate, '-bufsize', rate, ...more, f], { input: raw, stdio: ['pipe', 'ignore', 'inherit'] })
  timed(f); return f
}
/// Random jumps with the film from this address, and as much memory as in the window. With --blocks 48 it has to ask more often. Ends when all of them are right, or at the first that isn't.
const jumps = (f, url, args) => { let said = ''; const p = spawn(program, [f, '--helper', helper, '--times', `${f}.times`, '--url', url, '--blocks', '3584', ...args.split(' ')], { stdio: ['ignore', 'ignore', 'pipe'] }), begun = performance.now(); p.stderr.on('data', d => { said += d }); return new Promise(ok => p.on('close', code => ok({ code, said: said.trim(), took: performance.now() - begun }))) }
const right = r => assert.equal(r.code, 0, r.said)
const through = async (target, f) => { const door = await openDoor(target); try { await f(door) } finally { await door.close() } }

describe('the film\'s bytes', { concurrency: false }, () => {
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'source-')); mp4 = film('a.mp4', '3M'); mkv = film('a.mkv', '3M'); other = film('b.mp4', '4M')
    front = join(dir, 'front.mp4'); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', mp4, '-c', 'copy', '-movflags', '+faststart', front]); copyFileSync(`${mp4}.times`, `${front}.times`)
    if (!process.env.PEEBEE_TRY) execFileSync('blood', ['build', 'peebee.tryout.main', '-o', program], { cwd: join(root, 'clients'), stdio: ['ignore', 'ignore', 'inherit'] })
  })
  after(() => rmSync(dir, { recursive: true, force: true }))
  test('APP-3509 each kind of trouble by itself, and all of them at random', async () => {
    for (const f of [mp4, mkv]) await through(f, async door => { right(await jumps(f, `${door.url}/film`, '--jumps 100 --seed 1')); assert.ok(door.log.length <= 101, `${door.log.length} requests for 100 jumps`) })
    // Nor does a press on the slider cost another place in the file, only to find out that no key frame is near enough. Each is the first jump, before anything is here.
    // With the index at the end, opening the same MP4 can take one request more or less
    // depending on what came in before the trip to the index. Put it first for this comparison.
    for (const f of [front, mkv]) for (const to of [22_000_000, 37_900_000]) {
      const asked = []
      for (const how of ['', ' --loose 1']) await through(f, async door => { right(await jumps(f, `${door.url}/film`, `--jumps 1 --to ${to} --seed 1${how}`)); asked.push(door.log.length) })
      if (f === front) assert.ok(asked[0] <= 2, `${asked[0]} requests to open and jump`)
      assert.ok(asked[1] <= asked[0], `${asked[1]} requests for a press, and ${asked[0]} for a key`)
    }
    // It goes on from the byte where the line broke, and asks for nothing twice.
    for (const how of [{ after: 50000, cut: true }, { after: 5000, cut: true }, { refuse: 503 }, { late: 700 }, { rate: 1e6 }]) await through(mp4, async door => {
      door.next(how); right(await jumps(mp4, `${door.url}/film`, '--jumps 1 --to 1 --seed 1')); if (how.cut) assert.deepEqual([door.log[0].given, door.log[1].from], [how.after, how.after]); if (how.refuse) assert.equal(door.log[1].from, 0)
    })
    // Slower than the helper waits for a search when the place isn't wanted any more (#411).
    for (const f of [mp4, mkv]) await through(f, async door => { door.always({ late: 500 }); right(await jumps(f, `${door.url}/film`, '--jumps 3 --seed 1')) })
    const seed = +(process.env.SEED ?? Date.now() % 1e9); let n = seed; const next = () => { n = n + 0x6d2b79f5 | 0; let t = Math.imul(n ^ n >>> 15, 1 | n); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }; console.log(`APP-3509 seed ${seed}`)
    for (const [f, args] of [[mp4, '--jumps 40'], [mkv, '--jumps 40'], [mp4, '--jumps 40 --press 3 --hurry 2000 --kill 7']]) await through(f, async door => { door.always(trouble(next)); right(await jumps(f, `${door.url}/film`, `${args} --seed ${seed}`)); assert.ok(door.log.some(l => l.ended !== 'whole' || l.status === 503)) })
  })
  test('APP-3510 a jump gets through while the server keeps silent, and so does closing', async () => {
    // The first jump to a new place never gets an answer. The one after it has to come at once. The index lies in front, or
    // the silence can come while the helper opens the film, which no jump gets past (#450).
    await through(front, async door => { door.next({}); door.next({ late: Infinity }); door.next({ after: 1000, hang: Infinity }); const r = await jumps(front, `${door.url}/film`, '--jumps 6 --seed 5 --away 300'); right(r); assert.ok(r.took < 5000, `${r.took} ms`); assert.ok(door.log.filter(l => l.ended === 'left').length >= 2, JSON.stringify(door.log)) })
  })
  test('APP-3519 a server that falls silent while a film opens is asked again', async () => {
    // Nothing at all, or nothing after a line that broke. No jump gets past the film's first bytes.
    await Promise.all([[], [{ after: 300000, cut: true }]].map(first => through(mkv, async door => {
      for (const how of [...first, { late: Infinity }]) door.next(how); const r = await jumps(mkv, `${door.url}/film`, '--jumps 2 --seed 1'); right(r); assert.ok(r.took > 4900 && r.took < 7000, `${r.took} ms ${JSON.stringify(door.log)}`)
    })))
  })
  test('APP-3511 the server goes away and comes back', async () => {
    await through(mp4, async door => { const r = jumps(mp4, `${door.url}/film`, '--jumps 400 --seed 6 --pause 10 --blocks 48'); await until('some jumps', () => door.log.length > 60); await door.shut(); const before = door.log.length
      // sleep: it has to be away for longer than the first tries.
      await sleep(1500); await door.open(); right(await r); assert.ok(door.log.length > before + 60) })
  })
  test('APP-3512 another film takes its place, and nothing is mixed', async () => {
    // The same pictures in other bytes. The first request for more finds out.
    const at = join(dir, 'served.mp4'); copyFileSync(mp4, at); utimesSync(at, 1e9, 1e9)
    await through(at, async door => { const r = jumps(mp4, `${door.url}/film`, '--jumps 300 --seed 7 --pause 10 --blocks 48'); for (const f of [other, mp4]) { const n = door.log.length; await until('some jumps', () => door.log.length > n + 60); copyFileSync(f, `${at}.new`); utimesSync(`${at}.new`, f === mp4 ? 1.2e9 : 1.1e9, f === mp4 ? 1.2e9 : 1.1e9); renameSync(`${at}.new`, at) } const w = await r; right(w); assert.match(w.said, /Another film 2 times/) })
  })
  test('APP-3513 what the server refuses isn\'t asked for again', async () => {
    for (const refuse of [401, 403, 404]) await through(mp4, async door => { door.next({ refuse }); const r = await jumps(mp4, `${door.url}/film`, '--jumps 1 --seed 1'); assert.equal(r.code, 1); assert.match(r.said, /the server doesn't give the film/); assert.equal(door.log.length, 1); door.next({}); door.next({ refuse }); const later = await jumps(mp4, `${door.url}/film`, '--jumps 50 --seed 1 --blocks 48'); assert.equal(later.code, 1); assert.match(later.said, new RegExp(`the server said ${refuse}`)); assert.equal(door.log.length, 3) })
  })
  test('APP-3514 a recording without an index', async () => {
    // 1500 pictures in 23 MB, a keyframe every 4 s, and the first pictures after one need the one before.
    const ts = film('a.ts', '3M', ['-x264-params', 'nal-hrd=cbr:open-gop=1'])
    // Straight from the file, to count the blocks of 64 KB. All of it has 360.
    const one = execFileSync('sh', ['-c', `'${program}' '${ts}' --helper '${helper}' --times '${ts}.times' --blocks 2048 --jumps 1 --to 58000000 2>&1`], { encoding: 'utf8' }), read = +one.match(/, (\d+) blocks and/)[1] / 10; assert.ok(read < 180, one)
    await through(ts, async door => { right(await jumps(ts, `${door.url}/film`, '--jumps 200 --seed 1')); right(await jumps(ts, `${door.url}/film`, '--jumps 40 --press 3 --hurry 2000 --kill 7 --blocks 48 --seed 2')) })
  })
  test('APP-3516 a recording that was repacked, with several kinds of sound', () => {
    for (const sound of ['aac', 'ac3', 'mp2']) {
      const ts = join(dir, `${sound}.ts`), read = args => { const said = execFileSync('sh', ['-c', `'${program}' '${ts}' --helper '${helper}' --times '${ts}.times' --blocks 2048 ${args} 2>&1 || true`], { encoding: 'utf8' }); assert.match(said, /^✔/, `${sound}: ${said}`); return +said.match(/, (\d+) blocks and/)[1] / 10 }
      execFileSync('ffmpeg', ['-nostdin', '-v', 'quiet', '-y', '-i', mp4, '-f', 'lavfi', '-i', 'sine=300:r=48000', '-shortest', '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', sound, ts]); timed(ts)
      const first = read('--jumps 1 --to 1'); assert.ok(first < 32, `${sound}: ${first} blocks before the first picture`); read('--jumps 60 --seed 3')
    }
  })
  test('APP-3520 the fonts in a film are left where they are', async () => {
    const fonts = join(dir, 'fonts.ttf'), f = join(dir, 'fonts.mkv'), size = 60_000_000; writeFileSync(fonts, Buffer.alloc(size, 7))
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', mkv, '-attach', fonts, '-metadata:s:t', 'mimetype=application/x-truetype-font', '-c', 'copy', f]); timed(f)
    // What lies in the line's buffers when the player turns away was given too.
    await through(f, async door => { right(await jumps(f, `${door.url}/film`, '--jumps 1 --to 37900000 --seed 1')); const given = door.log.reduce((sum, l) => sum + l.given, 0); assert.ok(given < size / 2, `${given} bytes for one jump`) })
  })
  test('APP-3517 a recording that is still going on', { timeout: 30000 }, async () => {
    const all = readFileSync(film('all.ts', '3M')), at = join(dir, 'grows.ts'), piece = 188 * 200; let n = Math.floor(all.length / 376) * 188; writeFileSync(at, all.subarray(0, n)); timed(at)
    // It gets another date with each piece, from the moment when the player knows how long it is.
    let more; const grow = () => { appendFileSync(at, all.subarray(n, n + piece)); n += piece; const t = Date.now() / 1000 + n / 1e5; utimesSync(at, t, t) }
    try { await through(at, async door => { door.always(() => { if (more) return { late: 60 }; more = setTimeout(() => { more = setInterval(grow, 50) }, 30); return {} }); const r = await jumps(at, `${door.url}/film`, '--jumps 60 --seed 4'); right(r); assert.doesNotMatch(r.said, /Another film/); assert.ok(n > all.length / 2 + 20 * piece && n < all.length, `it grew all the time: ${n} of ${all.length}`); assert.ok(door.log.length < 150, `${door.log.length} requests`) }) } finally { clearInterval(more) }
  })
  test('APP-3280 a film to take along is whole, whatever happens on the way', async () => {
    const at = join(dir, 'home.mp4'), to = join(dir, 'along/film'), all = readFileSync(mp4), half = Math.floor(all.length / 2), left = () => readdirSync(join(dir, 'along')).sort(); copyFileSync(mp4, at); utimesSync(at, 1e9, 1e9)
    const take = (door, args = []) => new Promise(ok => { let said = ''; const p = spawn(program, [to, '--along', `${door.url}/film`, ...args], { stdio: ['ignore', 'ignore', 'pipe'] }); p.stderr.on('data', d => { said += d }); p.on('close', code => ok({ code, said: said.trim() })) }), gone = () => rmSync(join(dir, 'along'), { recursive: true, force: true })
    const whole = r => { assert.deepEqual([r.code, r.said], [0, `here ${all.length}`]); assert.ok(readFileSync(to).equals(all), 'not the same bytes') }
    await through(at, async door => {
      // The line breaks, the server has no time, and the line breaks again. Nothing is fetched twice.
      door.next({ after: 100000, cut: true }); door.next({ refuse: 503 }); door.next({ after: half, cut: true }); whole(await take(door)); assert.deepEqual(door.log.filter(l => l.status === 206).map(l => l.from), [0, 100000, 100000 + half])
      // It is here. The server isn't asked for it again.
      const n = door.log.length; whole(await take(door)); right(await jumps(mp4, to, '--jumps 100 --seed 3')); right(await jumps(mp4, to, '--jumps 30 --press 3 --hurry 2000 --kill 7 --blocks 12 --seed 4')); assert.equal(door.log.length, n); gone()
      // The app is closed in the middle, and goes on later.
      door.next({ after: half, hang: Infinity }); assert.deepEqual(await take(door, ['--away', '1500']), { code: 4, said: 'stopped' }); assert.deepEqual(left(), ['film.about', 'film.part']); whole(await take(door)); assert.equal(door.log.at(-1).from, half); gone()
      // The power fails: what came after the last sure byte is a hole.
      door.next({ after: half, hang: Infinity }); await take(door, ['--away', '1500']); appendFileSync(`${to}.part`, Buffer.alloc(50000)); whole(await take(door)); assert.equal(door.log.at(-1).from, half); gone()
      // Another file is there now. Nothing of the old one is in the new one.
      door.next({ after: half, hang: Infinity }); await take(door, ['--away', '1500']); copyFileSync(other, at); utimesSync(at, 1.1e9, 1.1e9); const r = await take(door); assert.equal(r.code, 0, r.said); assert.ok(readFileSync(to).equals(readFileSync(other)), 'a mix of two files'); gone()
      // Without enough room nothing is written, and it goes on as soon as there is some. The disk never gets full by this.
      const { bavail, bsize } = statfsSync(dir), spare = bavail * bsize - 1e6; { const n = door.log.length; assert.deepEqual(await take(door, ['--spare', `${spare}`]), { code: 3, said: 'full' }); assert.equal(door.log.length, n + 1); assert.deepEqual(left(), []) } assert.equal((await take(door)).code, 0); gone()
      // No more than one question, if the server says no.
      for (const refuse of [401, 403, 404]) { const n = door.log.length; door.next({ refuse }); assert.deepEqual(await take(door), { code: 2, said: `refused ${refuse}` }); assert.equal(door.log.length, n + 1) }
    })
  })
  test('APP-3283 a smaller film to take along is put together from all of its pieces, each once', async () => {
    // As a server makes it: a list that leads to another one, and pieces that begin at 10 s.
    const hls = join(dir, 'hls'), to = join(dir, 'small/film'), left = () => readdirSync(join(dir, 'small')).sort(), gone = () => rmSync(join(dir, 'small'), { recursive: true, force: true }); mkdirSync(hls)
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', mp4, '-c', 'copy', '-muxdelay', '10', '-f', 'hls', '-hls_time', '4', '-hls_list_size', '0', '-hls_segment_filename', join(hls, 'p%d.ts'), join(hls, 'main.m3u8')]); writeFileSync(join(hls, 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nmain.m3u8\n')
    const count = readdirSync(hls).filter(f => /^p/.test(f)).length, all = Buffer.concat(Array.from({ length: count }, (_, i) => readFileSync(join(hls, `p${i}.ts`)))); assert.ok(count > 10, `${count}`)
    let asked = [], odd = () => {}; const server = createServer((q, r) => { const f = q.url.slice(1).split('?')[0], b = readFileSync(join(hls, f)); if (/^p/.test(f)) asked.push(+f.slice(1, -3)); if (odd(f, r, b)) return; r.writeHead(200, { 'Content-Length': b.length }); r.end(b) }); await new Promise(ok => server.listen(0, '127.0.0.1', ok))
    const take = (args = []) => new Promise(ok => { let said = ''; asked = []; const p = spawn(program, [to, '--along', `http://127.0.0.1:${server.address().port}/master.m3u8`, '--parts', '1', ...args], { stdio: ['ignore', 'ignore', 'pipe'] }); p.stderr.on('data', d => { said += d }); p.on('close', code => ok({ code, said: said.trim() })) }), whole = r => { assert.deepEqual([r.code, r.said], [0, `here ${all.length}`]); assert.ok(readFileSync(to).equals(all), 'not all pieces, each once') }
    try {
      // One comes half, with and without its length, one not at all, and the server has no time for another.
      const faults = { 'p2.ts': (r, b) => { r.writeHead(200, { 'Content-Length': b.length }); r.write(b.subarray(0, 5000)); setTimeout(() => r.destroy(), 50) }, 'p4.ts': (r, b) => { r.writeHead(200); r.end(b.subarray(0, 5000)) }, 'p5.ts': r => r.destroy(), 'p7.ts': r => { r.writeHead(503); r.end() } }
      odd = (f, r, b) => { const x = faults[f]; delete faults[f]; x?.(r, b); return !!x }; whole(await take()); assert.deepEqual(asked, [...Array(count).keys()].flatMap(n => [2, 4, 5, 7].includes(n) ? [n, n] : [n]))
      // It plays from the disk, though its clock begins at 10 s.
      timed(to); right(await jumps(to, to, '--jumps 60 --seed 5')); gone()
      // The app is closed on the way, and the power fails: what isn't sure doesn't count.
      odd = f => f === 'p9.ts'; assert.deepEqual(await take(['--away', '1200']), { code: 4, said: 'stopped' }); assert.deepEqual(left(), ['film.about', 'film.part']); appendFileSync(`${to}.part`, Buffer.alloc(50000)); odd = () => {}; whole(await take()); assert.equal(asked[0], 9); gone()
      // The server makes other pieces now. Nothing of the old ones is in it.
      odd = f => f === 'p9.ts'; await take(['--away', '1200']); const list = readFileSync(join(hls, 'main.m3u8'), 'utf8'); writeFileSync(join(hls, 'main.m3u8'), list.replace(/#EXTINF[^\n]*\np0\.ts\n/, '')); odd = () => {}; const r = await take(); assert.equal(r.code, 0, r.said); assert.ok(readFileSync(to).equals(all.subarray(readFileSync(join(hls, 'p0.ts')).length)), 'a mix'); assert.equal(asked[0], 1); gone()
      odd = (f, r) => { r.writeHead(404); r.end(); return true }; assert.deepEqual(await take(), { code: 2, said: 'refused 404' })
    } finally { server.closeAllConnections(); server.close() }
  })
})
