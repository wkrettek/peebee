// Prepare the schedule once, before either player moves. Times are in seconds.
const turnSize = 10
export function seekPlan(length, count, scenario, random) {
  if (!Number.isFinite(length) || length < 40) throw Error('duel needs a film of at least 40 seconds')
  const start = Math.floor(length / 2)
  let previous = start
  const steps = Array.from({ length: count }, (_, i) => {
    let to
    if (scenario === 'near') {
      to = start - (i % 2 ? 0 : 3)
    } else {
      // Draw from the two intervals at least 12 seconds from the last request.
      const low = 500, high = Math.floor((length - 10) * 100), at = Math.round(previous * 100)
      const left = Math.max(0, at - 1200 - low + 1)
      const right = Math.max(0, high - at - 1200 + 1)
      const pick = random(left + right)
      to = (pick < left ? low + pick : at + 1200 + pick - left) / 100
    }
    previous = to
    return { to, wait: 150 + random(250) }
  })
  return { start, steps }
}

// Both players use the same sequence. Change who goes first between turns
// so drift across the run does not always favour one player.
export function * seekTurns(steps, players) {
  for (let i = 0; i < steps.length; i += turnSize) {
    const block = steps.slice(i, i + turnSize)
    const order = i / turnSize % 2 ? [...players].reverse() : players
    for (const player of order) yield { player, block }
  }
}

export const middle = values => [...values].sort((a, b) => a - b)[values.length >> 1]

// Resample matching turns of ten seeks. Keep the original pairing when a
// measurement is missing so a difficult seek cannot skew just one player.
export function apart(a, b, event, random) {
  const blocks = []
  let count = 0
  for (let i = 0; i < a.length; i += turnSize) {
    const pairs = []
    for (let j = i; j < Math.min(i + turnSize, a.length); j++) {
      const x = a[j], y = b[j]
      if (x.right && y?.right && Number.isFinite(x[event]) && Number.isFinite(y[event])) {
        pairs.push([x[event], y[event]])
      }
    }
    if (pairs.length) blocks.push(pairs)
    count += pairs.length
  }
  if (count < 40 || blocks.length < 4) return undefined
  const d = Array.from({ length: 2000 }, () => {
    const left = [], right = []
    for (let i = 0; i < blocks.length; i++) {
      for (const [x, y] of blocks[random(blocks.length)]) { left.push(x); right.push(y) }
    }
    return middle(left) - middle(right)
  }).sort((x, y) => x - y)
  return { from: d[50], to: d[1949], count }
}
