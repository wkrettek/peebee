// Only narrow a pull request when every file has known consumers.
import { execFileSync } from 'node:child_process'

const all = { clients: 9, player: 4, source: 1, film: 1, peebee: 2 }
function affected() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') return all
  let files
  try {
    files = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'], { encoding: 'utf8' })
  } catch { return all }
  const selected = {}
  for (const file of files.split('\0').filter(Boolean)) {
    if (/\.md$|^(design|packaging|perf)\//.test(file)) continue
    if (/^e2e\/(server\.test\.mjs|jellyfin-passed|layouts\.json)$/.test(file)) selected.peebee = all.peebee
    else if (/^e2e\/client\.test\.mjs$|^clients\/web\//.test(file)) selected.clients = all.clients
    else if (file === 'e2e/player.test.mjs') selected.player = all.player
    else if (/^e2e\/(source|sound)\.test\.mjs$/.test(file)) selected.source = all.source
    else if (/^e2e\/fuzz\/(film|loans|zoo)\.mjs$/.test(file)) selected.film = all.film
    else return all
  }
  return selected
}
const matrix = Object.entries(affected()).flatMap(([suite, count]) =>
  Array.from({ length: count }, (_, i) => ({ suite, shard: `${i + 1}/${count}` })))
console.log(`code=${matrix.length > 0}`)
console.log(`matrix=${JSON.stringify(matrix)}`)
