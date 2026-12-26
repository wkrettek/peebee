// Everyday tasks with the library that Jellyfin's Android apps and Findroid use. Needs Java and Gradle.
//   TARGET=peebee|jellyfin node e2e/apps/kotlin.mjs
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readyServer, USER, PASS } from '../lib.mjs'

const at = join(dirname(fileURLToPath(import.meta.url)), 'kotlin'), out = join(tmpdir(), 'peebee-kotlin'), run = (...a) => spawnSync(...a, { stdio: 'inherit' }).status
if (spawnSync('gradle', ['-q', '--project-cache-dir', join(out, 'cache'), '-p', at, 'installDist'], { stdio: 'inherit', env: { ...process.env, KT_BUILD: join(out, 'build') } }).status !== 0) throw Error('the program for the library could not be built')
const { server, admin } = await readyServer()
// So that there is a next one.
await admin.watched((await admin.episodes())[0].Id)
const r = run(join(out, 'build/install/kt/bin/kt'), [server.url, USER, PASS]); await server.close(); process.exit(r)
