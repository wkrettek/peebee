// Runs the iPhone tests in a simulator against our server. On a Mac, after clients/build.sh ios:
//   node e2e/ios.mjs SIMULATOR_ID [RESULT_FOLDER]
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PASS, USER, readyServer } from './lib.mjs'
const [phone, out = '/tmp/peebee-ios'] = process.argv.slice(2), ios = join(dirname(fileURLToPath(import.meta.url)), '../clients/ios')
const { server } = await readyServer()
rmSync(`${out}.xcresult`, { recursive: true, force: true })
// Signed for this Mac only: without any signature, iOS keeps the Keychain from the app.
// What starts with TEST_RUNNER_ reaches the test without it.
const r = spawnSync('xcodebuild', ['test', '-project', 'Peebee.xcodeproj', '-scheme', 'Peebee', '-destination', `id=${phone}`, '-derivedDataPath', 'build', '-resultBundlePath', `${out}.xcresult`, 'CODE_SIGN_IDENTITY=-'],
  { cwd: ios, stdio: 'inherit', env: { ...process.env, TEST_RUNNER_PEEBEE_SERVER: server.url, TEST_RUNNER_PEEBEE_USER: USER, TEST_RUNNER_PEEBEE_PASS: PASS } })
await server.close()
process.exit(r.status ?? 1)
