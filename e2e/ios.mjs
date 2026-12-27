// Runs the iPhone tests in a simulator against our server. On a Mac, after clients/build.sh ios:
//   node e2e/ios.mjs SIMULATOR_ID [RESULT_FOLDER]
import { spawnSync } from 'node:child_process'
import { copyFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MEDIA, PASS, USER, readyServer } from './lib.mjs'
const [phone, out = '/tmp/peebee-ios'] = process.argv.slice(2), ios = join(dirname(fileURLToPath(import.meta.url)), '../clients/ios')
// This review branch exercises the same poster and position as the web and desktop review.
console.log('The sample films are ready.')
copyFileSync(new URL('./ios-drift.jpg', import.meta.url), join(MEDIA, 'movies/Long Drift (2010)/poster.jpg'))
copyFileSync(new URL("./ios-wide.jpg", import.meta.url), join(MEDIA, "movies/Long Drift (2010)/backdrop.jpg"))
const { server, admin } = await readyServer()
console.log('The server has scanned the sample films.')
await admin.watchTo((await admin.movie('Long Drift')).Id, 160)
console.log('Long Drift is ready to resume at 2:40.')
rmSync(`${out}.xcresult`, { recursive: true, force: true })
// Signed for this Mac only: without any signature, iOS keeps the Keychain from the app.
// What starts with TEST_RUNNER_ reaches the test without it.
const r = spawnSync('xcodebuild', ['test', '-project', 'Peebee.xcodeproj', '-scheme', 'Peebee', '-destination', `id=${phone}`, '-derivedDataPath', 'build', '-resultBundlePath', `${out}.xcresult`, 'CODE_SIGN_IDENTITY=-'],
  { cwd: ios, stdio: 'inherit', env: { ...process.env, TEST_RUNNER_PEEBEE_SERVER: server.url, TEST_RUNNER_PEEBEE_USER: USER, TEST_RUNNER_PEEBEE_PASS: PASS } })
await server.close()
process.exit(r.status ?? 1)
