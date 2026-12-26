import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'

// The preload counts calls in the server process only. The window boundaries
// come from the same browser actions that the HTTP counters use.
export function fileCounts(dir, executable) {
  const so = join(dir, 'file-reads.so'), log = join(dir, 'file-reads.log')
  const server = realpathSync(executable)
  execFileSync('cc', ['-O2', '-shared', '-fPIC', '-o', so, join(import.meta.dirname, 'file-reads.c'), '-ldl'])
  const steps = []
  let current = null
  const offset = () => statSync(log).size
  return {
    env: {
      LD_PRELOAD: [so, process.env.LD_PRELOAD].filter(Boolean).join(':'),
      PEEBEE_BENCH_READ_PROGRAM: server,
      PEEBEE_BENCH_READ_LOG: log,
    },
    begin(name) {
      const start = offset()
      if (current) current.end = start
      current = { name, start }
      steps.push(current)
    },
    stop() {
      if (current) current.end = offset()
      current = null
    },
    save(write) {
      if (current) throw Error('file read measurement is still open')
      const records = readFileSync(log, 'utf8') // ASCII, so file offsets are string offsets.
      for (const { name, start, end } of steps) {
        const total = { file: { reads: 0, bytes: 0 }, db: { reads: 0, bytes: 0 } }
        for (const line of records.slice(start, end).split('\n')) {
          if (!line) continue
          const row = /^(file|db) ([1-9]\d*)$/.exec(line)
          if (!row) throw Error('invalid file read measurement')
          total[row[1]].reads++
          total[row[1]].bytes += Number(row[2])
        }
        for (const [kind, { reads, bytes }] of Object.entries(total)) {
          write(`${name}_${kind}_reads`, reads)
          write(`${name}_${kind}_read_bytes`, bytes)
        }
      }
    },
  }
}
