// Keep server groups together. Client and player tests can each run alone.
import { test as runTest, describe as runSuite } from 'node:test'

const [part, count] = (process.env.E2E_SHARD ?? '1/1').split('/').map(Number)
if (!Number.isInteger(part) || !Number.isInteger(count) || part < 1 || part > count) throw Error('expected E2E_SHARD=i/n')

// Approximate seconds for the longer cases. A new test goes to the least busy runner.
const seconds = {
  'noticing changes': 33, transcoding: 14, 'changing the files': 18, updating: 11,
  2861: 40, 790: 25, 1110: 40, 5160: 45, 1116: 20, 12212: 24, 1112: 32, 1229: 17,
  1224: 15, 2020: 15, 6071: 14, 12213: 13,
  3230: 40, 5870: 30, 5871: 25, 3518: 30, 4730: 18, 3497: 18, 34950: 12, 34956: 12
}
const load = Array(count).fill(0)
function share(register, usual) {
  return (name, options, fn) => {
    const i = load.indexOf(Math.min(...load))
    load[i] += seconds[name.match(/^APP-(\d+)/)?.[1] ?? name] ?? usual
    if (i + 1 === part) return register(name, options, fn)
  }
}
export const test = share(runTest, process.env.CLIENT === 'web' ? 4 : 6)
export const suite = share(runSuite, 2)
