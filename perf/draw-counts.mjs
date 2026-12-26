// V8 changes its optimization during precise coverage. This probe belongs in
// an opt-in run, separate from saved timing and CPU measurements.
export async function idleDraws(session, web) {
  await session.send('Profiler.enable')
  await session.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false })
  const host = new URL('host.js', web).href

  // Taking a sample also resets the call counts.
  async function sample() {
    const { result } = await session.send('Profiler.takePreciseCoverage')
    const paints = result.filter(s => s.url === host)
      .flatMap(s => s.functions.filter(f => f.functionName === 'paint'))
    if (paints.length > 1) throw Error('ambiguous Peebee web paint function')
    return paints[0]?.ranges[0].count
  }

  return {
    async begin() {
      if (!(await sample() > 0)) throw Error('Peebee web paint function is missing from Chromium coverage')
    },
    async end() {
      // Coverage may omit a function that was never called in this interval.
      const draws = await sample() ?? 0
      await session.send('Profiler.stopPreciseCoverage')
      await session.send('Profiler.disable')
      return draws
    },
  }
}
