// Runs the iPhone tests in a simulator against our server. On a Mac, after clients/build.sh ios:
//   node e2e/ios.mjs SIMULATOR_ID [RESULT_FOLDER]
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDoor } from './door.mjs'
import { prepare, run } from './ios-simulator.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url))), ios = join(root, 'clients/ios')
const project = ['-project', 'Peebee.xcodeproj', '-scheme', 'Peebee', '-derivedDataPath', 'build', 'CODE_SIGN_IDENTITY=-']
const [first, ...args] = process.argv.slice(2)
const local = first === '--local'
const { phone, only } = local ? await prepare(root, project, args) : { phone: first }
const test = local ? ['test-without-building', '-parallel-testing-enabled', 'NO'] : ['test']
if (only) test.push(`-only-testing:PeebeeTests/${only}`)
const out = (local ? undefined : args[0]) ?? join(mkdtempSync(join(tmpdir(), 'peebee-results-')), 'ios')
console.log(`Results: ${out}.xcresult`)
if (local) process.env.MEDIA ??= join(root, 'build/media')
const { MEDIA, PASS, USER, probe, readyServer, scan, until } = await import('./lib.mjs')
// Simulator can send sound to the Mac's speakers. Keep the shared fixtures intact.
const media = mkdtempSync(join(tmpdir(), 'peebee-ios-'))
process.on('exit', () => rmSync(media, { recursive: true, force: true }))
const drift = join(media, 'movies/Long Drift (2010)/Long Drift (2010)')
const spanish = join(media, 'embedded.srt')
writeFileSync(spanish, '1\n00:00:00,000 --> 00:06:40,000\nEn la orilla\n')
for (const dir of ['movies', 'shows']) {
  for (const file of readdirSync(join(MEDIA, dir), { recursive: true })) {
    if (!/\.(mp4|mkv|jpg)$/.test(file)) continue
    const source = join(MEDIA, dir, file), dest = join(media, dir, file)
    mkdirSync(dirname(dest), { recursive: true })
    if (file.endsWith('.jpg')) { copyFileSync(source, dest); continue }
    const flags = file.endsWith('.mp4') ? ['-movflags', '+faststart'] : []
    const embedded = dest === drift + '.mp4'
    const inputs = embedded ? ['-i', spanish] : []
    // Browse both episodes before the last three minutes, when the next one starts buffering.
    const repeat = file.includes('Fin Tales S01E') ? ['-stream_loop', '29'] : []
    const tracks = embedded ? ['-map', '1:s:0', '-c:s', 'mov_text', '-metadata:s:s:0', 'language=spa'] : ['-map', '0:s?']
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...repeat, '-i', source, ...inputs, '-map', '0:v:0', '-an', '-c', 'copy', ...tracks, ...flags, dest])
    const streams = probe(dest).streams
    if (!streams.some(s => s.codec_type === 'video') || streams.some(s => s.codec_type === 'audio')) throw Error(`Expected silent video in ${file}`)
  }
}
// Two sidecars alongside the embedded subtitle, including simultaneous positioned cues.
writeFileSync(drift + '.fr.srt', '1\n00:00:00,000 --> 00:06:40,000\nSur la rive\n')
writeFileSync(drift + '.en.ass', String.raw`[Script Info]
ScriptType: v4.00+
PlayResX: 640
PlayResY: 360
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour
Style: Default,Arial,36,&H0000FFFF
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:06:40.00,Default,,0,0,0,,{\an7\pos(45,26)}North
Dialogue: 0,0:00:00.00,0:06:40.00,Default,,0,0,0,,{\an7\pos(500,26)}South
`)
const { server, admin } = await readyServer(media), door = await openDoor(server.url)
// Leave enough episodes below the finger for a flick to coast.
const season = join(media, 'shows/Fin Tales (2020)/Season 02/Fin Tales S02E0')
for (let n = 2; n <= 9; n++) copyFileSync(season + '1.mp4', season + n + '.mp4')
await scan(admin, 'the longer second season', async () => (await admin.episodes()).length === 11)
const green = await admin.movie('A Green Sea')
const [episode, next] = await admin.episodes()
const overview = 'A storm cuts power to the harbour. The crew returns to shore to find a light still flashing across the bay. '.repeat(10)
const edited = await admin.post(`/Items/${episode.Id}`, { ...await admin.item(episode.Id), Name: 'The Bay', Overview: overview })
if (edited.status !== 204) throw Error(`editing the first episode: ${edited.status}`)
door.lag(new RegExp(`/${next.Id}/PlaybackInfo`, 'i'), 5000)
const clip = readFileSync(join(media, 'movies/A Green Sea (2005)/A Green Sea (2005).mp4'))
let partial = false
const hold = createServer(async (request, response) => {
  if (request.url === '/pending') {
    try { await until('an unfinished range', () => partial, 5000); response.end('partial') }
    catch { response.writeHead(500).end() }
    return
  }
  if (request.url !== '/') {
    const size = clip.length
    if (request.headers.range !== `bytes=0-${size - 1}`) return response.writeHead(416).end()
    const from = request.url === '/wrong' ? 1 : 0
    response.writeHead(206, { 'Content-Range': `bytes ${from}-${size - 1}/${size}`, 'Content-Length': size })
    response.write(clip.subarray(0, 100), () => {
      if (request.url === '/cut') response.destroy()
      else if (request.url === '/hold') partial = true
      else response.end(clip.subarray(100))
    })
    return
  }
  // Leave metadata and authorization available while withholding the film after relaunch.
  try {
    await until('the direct file to be buffered', () => door.log.some(l => l.path.includes(green.Id) && l.ended === 'whole' && l.given > 0), 10000)
    door.always({ late: Infinity })
    response.end('held')
  } catch { response.writeHead(500).end() }
})
hold.listen(0, '127.0.0.1')
await once(hold, 'listening')
// Signed for this Mac only: without any signature, iOS keeps the Keychain from the app.
// What starts with TEST_RUNNER_ reaches the test without it.
try {
  await run('xcodebuild', [...test, ...project, '-destination', `id=${phone}`, '-resultBundlePath', `${out}.xcresult`],
    { cwd: ios, env: { ...process.env, TEST_RUNNER_PEEBEE_SERVER: door.url, TEST_RUNNER_PEEBEE_SIZE: String(clip.length), TEST_RUNNER_PEEBEE_HOLD: `http://127.0.0.1:${hold.address().port}`, TEST_RUNNER_PEEBEE_USER: USER, TEST_RUNNER_PEEBEE_PASS: PASS } })
  if (only) {
    const summary = await run('xcrun', ['xcresulttool', 'get', 'test-results', 'summary', '--path', `${out}.xcresult`], { capture: true })
    if (!JSON.parse(summary).totalTestCount) throw Error(`No tests matched ${only}`)
  }
} finally {
  hold.close()
  await door.close()
  await server.close()
}
