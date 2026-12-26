import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apart, seekPlan, seekTurns } from './duel-plan.mjs'

test('a seek plan starts at the same point with each player', () => {
  const draw = n => Math.floor(n / 2)
  for (const scenario of ['cold', 'warm', 'near']) {
    const plan = seekPlan(60, 24, scenario, draw)
    const turns = [...seekTurns(plan.steps, ['app', 'mpv'])]
    assert.deepEqual(turns.map(x => x.player), ['app', 'mpv', 'mpv', 'app', 'app', 'mpv'])
    for (const player of ['app', 'mpv']) {
      assert.deepEqual(turns.filter(x => x.player === player).flatMap(x => x.block), plan.steps)
    }
    let from = plan.start
    for (const { to, wait } of plan.steps) {
      assert.ok(to >= 5 && to <= 50)
      if (scenario === 'near') assert.equal(Math.abs(to - from), 3)
      else assert.ok(Math.abs(to - from) >= 12)
      assert.ok(wait >= 150 && wait < 400)
      from = to
    }
  }
})

test('the interval keeps the same seek pairs and skips incorrect and missing samples', () => {
  const app = Array.from({ length: 50 }, (_, i) => ({ right: true, exact: 50 + i * i }))
  const mpv = app.map(x => ({ ...x, exact: x.exact - 11 }))
  app[5] = { right: false, exact: 90000 }
  delete mpv[15].exact
  let seed = 349
  const random = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) % n
  const result = apart(app, mpv, 'exact', random)
  assert.deepEqual(result, { from: 11, to: 11, count: 48 })
  assert.equal(apart(app.slice(0, 40), mpv.slice(0, 40), 'exact', random), undefined)
})
