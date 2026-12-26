// Leaves the data folder of a real Jellyfin that was used a little, as it is after it was stopped:
//   e2e/run.sh leave FOLDER      for tools/try-install.sh
import assert from 'node:assert/strict'
import { cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MEDIA, readyServer, sleep } from './lib.mjs'
const to = process.argv[2], { server, admin } = await readyServer(), film = async n => (await admin.movie(n)).Id
const kid = (await admin.post('/Users/New', { Name: 'nemo', Password: 'nemo-Pass' })).json; await admin.post(`/Users/${kid.Id}/Policy`, { ...kid.Policy, EnableContentDownloading: false })
// Long Drift has no picture beside the film. Only a move that brings Jellyfin's pictures can give it this one.
const long = await film('Long Drift'), picture = readFileSync(join(MEDIA, 'movies/Red Tide (2019)/poster.jpg'))
assert.equal((await admin.post(`/Items/${long}/Images/Primary`, picture.toString('base64'), { raw: true, headers: { 'Content-Type': 'image/jpeg' } })).status, 204)
await admin.watched(await film('Red Tide')); await admin.watchTo(long, 100); await sleep(1000)
await server.stop(); cpSync(join(server.dir, 'data'), to, { recursive: true }); await server.close().catch(() => {}); console.log(admin.token)
