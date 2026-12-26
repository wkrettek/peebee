// e2e/run.sh loans. From player-design, design/round2/correct/joint.py (#349).
// Three jumps, two readers and one FIFO in each direction. Visit each state
// once. No clock or seed is needed, as every step advances a finite sequence.
// A reader needs one block per jump. A read and its return can be delayed
// independently of the other reader, even when they share a slot.
import assert from 'node:assert/strict'

function explore(slots, apart, fault) {
  const seen = new Set(), path = []
  const last = 3
  const block = (run, cursor) => 2 * run + (apart ? cursor : 0)
  // sent is the latest jump requested, run the latest one received.
  // bytes records which block is in each slot. A HAVE travels with its
  // own loan number, so a BACK from a previous jump still has one owner.
  const start = {
    sent: 0, run: 0, helper: [], app: [], readers: ['idle', 'idle'], pending: [0, 0],
    room: [2, 2], bytes: Array(slots).fill(null), uses: Array(slots).fill(0), serial: 0, loans: {}
  }
  let finished = 0
  function visit(s) {
    const key = JSON.stringify(s)
    if (seen.has(key)) return
    seen.add(key)
    let moves = 0
    function step(event, changes) {
      moves++
      path.push(event)
      visit({ ...s, ...changes })
      path.pop()
    }
    const { sent, run, helper, app, readers, pending, room, bytes, uses, serial, loans } = s
    if (sent < last) {
      const goal = sent + 1
      step(['send GOAL', goal], { sent: goal, helper: [...helper, { goal }] })
    }
    // A reader is either in a named phase or holding the HAVE it is reading.
    const back = m => ({ back: m.loan })
    const reading = r => typeof r === 'object'
    if (helper.length) {
      const [m, ...rest] = helper
      if (m.goal) {
        step(['receive GOAL', m.goal], {
          run: m.goal, helper: rest, readers: ['start', 'start'],
          app: [...app, ...readers.filter(reading).map(back)]
        })
      } else if (m.run === run && readers[m.cursor] === 'wait') {
        step(['read', m], { helper: rest, readers: readers.with(m.cursor, m) })
      } else {
        step(['late HAVE', m], { helper: rest, app: fault === 'drop late' ? app : [...app, back(m)] })
      }
    }
    for (const [cursor, r] of readers.entries()) {
      if (r === 'start') {
        step(['NEED', cursor, run], { readers: readers.with(cursor, 'wait'), app: [...app, { cursor, run }] })
      } else if (reading(r)) {
        if (bytes[r.slot] !== block(run, cursor)) throw Error('wrong bytes')
        step(['send BACK', r.loan], { readers: readers.with(cursor, 'done'), app: [...app, back(r)] })
      }
    }
    if (app.length) {
      const [m, ...rest] = app
      if (m.back) {
        assert.notEqual(loans[m.back], undefined, 'unknown or repeated BACK')
        const { slot, cursor } = loans[m.back]
        const left = { ...loans }
        delete left[m.back]
        const remaining = fault === 'first return' ? 0 : uses[slot] - 1
        step(['receive BACK', m.back], {
          app: rest, loans: left, uses: uses.with(slot, remaining), room: room.with(cursor, room[cursor] + 1)
        })
      } else {
        step(['receive NEED', m], { app: rest, pending: pending.with(m.cursor, m.run) })
      }
    }
    for (const [cursor, goal] of pending.entries()) {
      if (!goal) continue
      // A new goal does not cancel loans. Only a new NEED advances the cursor.
      if (!room[cursor] && fault !== 'unlimited') continue
      const wanted = block(goal, cursor), hit = bytes.indexOf(wanted)
      for (const [slot, old] of bytes.entries()) {
        if (hit >= 0 ? slot !== hit : uses[slot] !== 0) continue
        // Never-used slots are interchangeable.
        if (old === null && slot !== bytes.indexOf(null)) continue
        // Also protect a loan while its HAVE or BACK is still in flight.
        if (hit < 0 && !fault) assert.ok(!Object.values(loans).some(l => l.slot === slot), 'overwrote a loan')
        if (Object.values(loans).filter(l => l.cursor === cursor).length >= 2) throw Error('third loan')
        const loan = serial + 1, have = { loan, run: goal, cursor, slot }
        step(['HAVE', have], {
          serial: loan, loans: { ...loans, [loan]: { slot, cursor } }, room: room.with(cursor, room[cursor] - 1),
          bytes: bytes.with(slot, wanted), uses: uses.with(slot, uses[slot] + 1),
          pending: pending.with(cursor, 0), helper: [...helper, have]
        })
      }
    }
    if (!moves) {
      if (run !== last || !readers.every(r => r === 'done')) throw Error('stuck')
      // For the dropped-return control keep looking for a complete stall.
      if (!fault) {
        assert.deepEqual(loans, {}, 'outstanding loan')
        assert.ok(uses.every(n => n === 0), 'slot still held')
      }
      finished++
    }
  }
  try { visit(start) } catch (e) {
    throw Error([e.message, ...path.map(event => JSON.stringify(event))].join('\n'), { cause: e })
  }
  assert.ok(finished)
  console.log(slots, 'slots,', apart ? 'separate blocks' : 'shared block', seen.size, 'states,', finished, 'endings')
}

// Demand the two round 2 failures and the missing limit before accepting the new rules.
// Two slots expose the stall in just three jumps. Four match the small store.
assert.throws(() => explore(2, false, 'first return'), /^Error: wrong bytes\n/)
assert.throws(() => explore(2, false, 'drop late'), /^Error: stuck\n/)
assert.throws(() => explore(4, false, 'unlimited'), /^Error: third loan\n/)
for (const slots of [2, 4]) for (const apart of [false, true]) explore(slots, apart)
