// Leaves the data folder of a real Jellyfin that was used a little, as it is after it was stopped:
//   e2e/run.sh leave FOLDER      for tools/try-install.sh
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { readyServer, sleep } from './lib.mjs'
const to = process.argv[2], { server, admin } = await readyServer(), film = async n => (await admin.movie(n)).Id
const kid = (await admin.post('/Users/New', { Name: 'nemo', Password: 'nemo-Pass' })).json; await admin.post(`/Users/${kid.Id}/Policy`, { ...kid.Policy, EnableContentDownloading: false })
await admin.watched(await film('Red Tide')); await admin.watchTo(await film('Long Drift'), 100); await sleep(1000)
await server.stop(); cpSync(join(server.dir, 'data'), to, { recursive: true }); await server.close().catch(() => {}); console.log(admin.token)
