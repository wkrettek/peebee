// Keep server groups together. Client and player tests can each run alone.
import { test as runTest, describe as runSuite } from 'node:test'

const [part, count] = (process.env.E2E_SHARD ?? '1/1').split('/').map(Number)
if (!Number.isInteger(part) || !Number.isInteger(count) || part < 1 || part > count) throw Error('expected E2E_SHARD=i/n')

// Reserve room for long cases near the end without changing test order.
function share(register, usual, seconds, late = {}) {
  const load = Array(count).fill(0)
  function assign(time) {
    const i = load.indexOf(Math.min(...load))
    load[i] += time
    return i
  }
  const reserved = new Map()
  for (const [ids, time] of Object.entries(late)) {
    const i = assign(time)
    for (const id of ids.split(' ')) reserved.set(id, i)
  }
  return (name, options, fn) => {
    const id = name.match(/^APP-(\d+)/)?.[1] ?? name
    const i = reserved.get(id) ?? assign(seconds[id] ?? usual)
    reserved.delete(id)
    if (i + 1 === part) return register(name, options, fn)
  }
}
export const suite = share(runSuite, 2, {
  'noticing changes': 33, transcoding: 14, 'changing the files': 18, updating: 11
})
export const player = share(runTest, 5, {
  5870: 29, 5871: 23, 5875: 19, 3497: 18, 4730: 15, 34950: 12, 34956: 12, 34957: 11, 34953: 10, 5876: 9, 3493: 8, 5873: 8
}, { 3230: 39, 3518: 28 })
const common = { 2861: 47, 5160: 22, 1110: 43, 1112: 32, 790: 24, 1116: 20, 1229: 17, 2020: 16, 1224: 14 }
// Other native clients probe these ports on startup. Only one runs on the first machine.
const discovery = { '1540 1541 1542 1543 1544 1545 1546': 35 }
export const test = process.env.CLIENT === 'web'
  ? share(runTest, 4, { ...common, 5302: 8, 12200: 8, 3230: 23, 32: 16, 1222: 13, 2860: 13, 14: 10, 12212: 12, 12213: 10, 22: 8, 31: 1 })
  : share(runTest, 5, { ...common, 6071: 13, 6070: 9, 710: 8, 12212: 21, 12213: 16, 1190: 12, 12211: 11, 28: 11, 42: 11, 22: 10, 32: 10, 29: 10, 2860: 8, 2863: 10, 24: 3, 5302: 8 }, discovery)
