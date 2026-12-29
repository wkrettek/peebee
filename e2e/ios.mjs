// Runs the iPhone tests in a simulator against our server. On a Mac, after clients/build.sh ios:
//   node e2e/ios.mjs SIMULATOR_ID [RESULT_FOLDER]
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDoor } from './door.mjs'
import { MEDIA, PASS, USER, probe, readyServer, until } from './lib.mjs'
const [phone, out = '/tmp/peebee-ios'] = process.argv.slice(2), ios = join(dirname(fileURLToPath(import.meta.url)), '../clients/ios')
// Simulator can send sound to the Mac's speakers. Keep the shared fixtures intact.
const media = mkdtempSync(join(tmpdir(), 'peebee-ios-'))
process.on('exit', () => rmSync(media, { recursive: true, force: true }))
for (const dir of ['movies', 'shows']) {
  for (const file of readdirSync(join(MEDIA, dir), { recursive: true })) {
    if (!/\.(mp4|mkv|jpg)$/.test(file)) continue
    const source = join(MEDIA, dir, file), dest = join(media, dir, file)
    mkdirSync(dirname(dest), { recursive: true })
    if (file.endsWith('.jpg')) { copyFileSync(source, dest); continue }
    const flags = file.endsWith('.mp4') ? ['-movflags', '+faststart'] : []
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', source, '-map', '0:v:0', '-map', '0:s?', '-an', '-c', 'copy', ...flags, dest])
    const streams = probe(dest).streams
    if (!streams.some(s => s.codec_type === 'video') || streams.some(s => s.codec_type === 'audio')) throw Error(`Expected silent video in ${file}`)
  }
}
const { server, admin } = await readyServer(media), door = await openDoor(server.url)
const green = await admin.movie('A Green Sea')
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
rmSync(`${out}.xcresult`, { recursive: true, force: true })
// Signed for this Mac only: without any signature, iOS keeps the Keychain from the app.
// What starts with TEST_RUNNER_ reaches the test without it.
try {
  const r = spawn('xcodebuild', ['test', '-project', 'Peebee.xcodeproj', '-scheme', 'Peebee', '-destination', `id=${phone}`, '-derivedDataPath', 'build', '-resultBundlePath', `${out}.xcresult`, 'CODE_SIGN_IDENTITY=-'],
    { cwd: ios, stdio: 'inherit', env: { ...process.env, TEST_RUNNER_PEEBEE_SERVER: door.url, TEST_RUNNER_PEEBEE_SIZE: String(clip.length), TEST_RUNNER_PEEBEE_HOLD: `http://127.0.0.1:${hold.address().port}`, TEST_RUNNER_PEEBEE_USER: USER, TEST_RUNNER_PEEBEE_PASS: PASS } })
  const [status] = await once(r, 'exit')
  process.exitCode = status ?? 1
} finally {
  hold.close()
  await door.close()
  await server.close()
}
