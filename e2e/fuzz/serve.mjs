// Starts one server for a fuzzer, which needs both kinds at once: TARGET=... node serve.mjs [FOLDER]
// It has the libraries in FOLDER, a user and an administrator. Says where it is, and stops with its input.
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { Server } from '../server.mjs'
import { Api, addLibrary, finishSetup, scan, sleep } from '../lib.mjs'

const [root, films, others] = [process.argv[2], +process.argv[3], +process.argv[4]]
const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('fuzz')
if (root) for (const [name, kind] of [['Films', 'movies'], ['Shows', 'tvshows']]) if (existsSync(join(root, name))) await addLibrary(api, name, kind, join(root, name))
if (root) await scan(api, 'the scan', async () => { const all = (await api.items('recursive=true&includeItemTypes=Movie,Episode&fields=Path')).Items; return all.length === films + others && all.every(i => i.RunTimeTicks > 0) })
await sleep(process.env.TARGET === 'jellyfin' ? 3000 : 0)
console.log(JSON.stringify({ url: server.url, token: api.token, user: api.userId }))
process.stdin.on('data', () => {}).on('end', async () => { await server.close(); process.exit(0) })
