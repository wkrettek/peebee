// Run the branch's server tests twice. Only an assertion in a selected test can prove a fix.
import { run } from 'node:test'

const [main, fix, ...ids] = process.argv.slice(2)
const patterns = ids.map(id => new RegExp(`\\b${id}\\b`))

async function check(bin, label) {
  process.env.PEEBEE = bin
  const results = new Map()
  let broken = false
  for await (const { type, data } of run({ files: ['server.test.mjs'], testNamePatterns: patterns })) {
    if (type === 'test:stderr') process.stderr.write(data.message)
    if (type !== 'test:fail' && type !== 'test:pass') continue
    const { name, details: { error, type: kind } } = data
    // A suite repeats its children's failures. A hook or the file itself failing spoils the run.
    if (kind === 'suite' && error?.failureType === 'subtestsFailed') continue
    if (error && error.failureType !== 'cancelledByParent')
      console.error(`${label}, ${name}: ${error.cause?.message ?? error.message}`)
    if (kind !== 'test' || !patterns.some(re => re.test(name))) {
      if (error) broken = true
      continue
    }
    let result = 'pass'
    if (error) result = error.failureType === 'testCodeFailure' && error.cause?.code === 'ERR_ASSERTION' ? 'fail' : null
    if (data.skip || data.todo || results.has(name)) result = null
    results.set(name, result)
  }
  return broken ? new Map() : results
}

const before = await check(main, 'main'), after = await check(fix, 'branch')
const tests = new Set([...before.keys(), ...after.keys()])
for (const [i, id] of ids.entries()) {
  // One ID can cover several cases. Compare the same set, and require every case to pass afterwards.
  const names = [...tests].filter(name => patterns[i].test(name))
  if (!names.length || names.some(name => !before.get(name) || !after.get(name))) {
    console.log(`${id}: couldn't run`)
    process.exitCode = 2
    continue
  }
  const result = run => names.some(name => run.get(name) === 'fail') ? 'fail' : 'pass'
  const a = result(before), b = result(after), proven = a === 'fail' && b === 'pass'
  console.log(`${id}: ${a} -> ${b}, ${proven ? 'proven' : 'not proven'}`)
  if (!proven && !process.exitCode) process.exitCode = 1
}
