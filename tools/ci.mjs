// Only narrow a pull request when every file has known consumers.
import { execFileSync } from 'node:child_process'

const all = { clients: 8, player: 5, source: 1, film: 1, peebee: 2, sound: 1 }
function affected() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') return all
  let files
  try {
    files = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'], { encoding: 'utf8' })
  } catch { return all }
  const selected = {}
  function add(...suites) { for (const suite of suites) selected[suite] = all[suite] }
  for (const file of files.split('\0').filter(Boolean)) {
    if (/\.md$|^(design|packaging|perf)\//.test(file)) continue
    if (/^e2e\/(server\.test\.mjs|jellyfin-passed|layouts\/[^/]+\.json)$/.test(file)) add('peebee')
    else if (/^e2e\/client\.test\.mjs$|^clients\/web\//.test(file)) add('clients')
    else if (file === 'e2e/player.test.mjs') add('player')
    else if (file === 'e2e/source.test.mjs') add('source')
    else if (file === 'e2e/sound.test.mjs') add('sound')
    else if (/^e2e\/fuzz\/(film|loans|zoo)\.mjs$/.test(file)) add('film')
    else if (file.startsWith('server/')) add('clients', 'player', 'peebee')
    else if (/^clients\/(app|font|icon|ios)\//.test(file)) add('clients', 'player')
    // The standalone media tests use the native decoder without starting the app or server.
    else if (/^clients\/(native|film|source|sound)\//.test(file)) add('clients', 'player', 'source', 'film', 'sound')
    else if (file.startsWith('clients/tryout/')) add('source', 'film')
    else return all
  }
  return selected
}
const matrix = Object.entries(affected()).flatMap(([suite, count]) =>
  Array.from({ length: count }, (_, i) => ({ suite, shard: `${i + 1}/${count}` })))
console.log(`code=${matrix.length > 0}`)
console.log(`matrix=${JSON.stringify(matrix)}`)
