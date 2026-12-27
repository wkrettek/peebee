// Runs the iPhone tests in a simulator against our server. On a Mac, after clients/build.sh ios:
//   node e2e/ios.mjs SIMULATOR_ID [RESULT_FOLDER]
import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MEDIA, PASS, USER, readyServer } from './lib.mjs'
const [phone, out = '/tmp/peebee-ios'] = process.argv.slice(2), ios = join(dirname(fileURLToPath(import.meta.url)), '../clients/ios')
// Only for this simulator run. Check a drawing, two lines of text and the Off button.
writeFileSync(join(MEDIA, 'movies/Long Drift (2010)/Long Drift (2010).en.ass'), String.raw`[Script Info]
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize
Style: Default,Arial,20

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:04:00.00,Default,,0,0,0,,{\p1\pos(9,9)}m 0 0 l 100 0 100 100{\p0}
Dialogue: 0,0:00:00.00,0:04:00.00,Default,,0,0,0,,{\an8\i1}The last light on the water.\NOne sail is coming home.{\i0}
`, { flag: 'wx' })
const { server } = await readyServer()
rmSync(`${out}.xcresult`, { recursive: true, force: true })
// Signed for this Mac only: without any signature, iOS keeps the Keychain from the app.
// What starts with TEST_RUNNER_ reaches the test without it.
const r = spawnSync('xcodebuild', ['test', '-project', 'Peebee.xcodeproj', '-scheme', 'Peebee', '-destination', `id=${phone}`, '-derivedDataPath', 'build', '-resultBundlePath', `${out}.xcresult`, 'CODE_SIGN_IDENTITY=-'],
  { cwd: ios, stdio: 'inherit', env: { ...process.env, TEST_RUNNER_PEEBEE_SERVER: server.url, TEST_RUNNER_PEEBEE_USER: USER, TEST_RUNNER_PEEBEE_PASS: PASS } })
await server.close()
process.exit(r.status ?? 1)
