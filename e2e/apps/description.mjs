// Jellyfin's own description of its API. Only a running Jellyfin has it, so the first who needs it asks one
// and keeps it with the tools, not here.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const kept = join(process.env.PEEBEE_TOOLS ?? join(process.env.HOME, '.peebee'), 'openapi.json')
export function description() {
  if (!existsSync(kept)) {
    console.error('Getting the description of the API from Jellyfin...')
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, TARGET: 'jellyfin' }, stdio: 'inherit' }); if (r.status) throw Error('Jellyfin did not give it: run tools/setup.sh reference')
  }
  return JSON.parse(readFileSync(kept, 'utf8'))
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { Server } = await import('../server.mjs'), s = await Server.fresh()
  try { const r = await fetch(`${s.url}/api-docs/openapi.json`); if (r.status !== 200) throw Error(`${r.status}`); writeFileSync(kept, await r.text()) } finally { await s.close() }
}
