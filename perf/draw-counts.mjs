import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// V8 changes its optimization during precise coverage. This probe belongs in
// an opt-in run, separate from saved timing and CPU measurements.
export async function drawCounts(session, web) {
  await session.send('Profiler.enable')
  await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
  const host = new URL('peebee.js', web).href
  // The bundle shortens names, and both the host and the text renderer have a paint.
  // Only the host passes both canvases to draw. V8 counts offsets in the same source.
  const file = process.env.PEEBEE_WEB ? join(process.env.PEEBEE_WEB, 'peebee.js') : new URL('../build/web/peebee.js', import.meta.url)
  const source = readFileSync(file, 'utf8'), draw = source.indexOf('baseInk:')
  if (draw < 0 || draw !== source.lastIndexOf('baseInk:')) throw Error('expected one Peebee web paint function')
  const paint = source.lastIndexOf('function ', draw)

  // Taking a sample also resets the call counts.
  async function sample() {
    const { result } = await session.send('Profiler.takePreciseCoverage')
    const paints = result.filter(s => s.url === host)
      .flatMap(s => s.functions.filter(f => f.ranges[0].startOffset === paint && f.ranges[0].endOffset > draw))
    if (paints.length > 1) throw Error('ambiguous Peebee web paint function')
    return paints[0]?.ranges[0].count
  }

  const totals = new Map()
  let current, found = false
  async function take() {
    const count = await sample()
    if (!found && !(count > 0)) throw Error('Peebee web paint function is missing from Chromium coverage')
    found = true
    // Coverage may omit a function that was never called in this interval.
    if (current) totals.set(current, count ?? 0)
  }

  return {
    async begin(name) { await take(); current = name },
    async stop() { if (current) await take(); current = undefined },
    async save(write) {
      if (current) throw Error('draw measurement is still open')
      await session.send('Profiler.stopPreciseCoverage')
      await session.send('Profiler.disable')
      for (const [name, total] of totals) write(`${name}_draws`, total)
    },
  }
}
