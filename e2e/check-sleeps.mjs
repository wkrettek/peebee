// Keep the existing fixed sleeps while #289 works through them. Each entry is the
// first 12 hex digits of SHA-256 of the trimmed source line. Count repetitions so
// copying an existing wait does not grant a new exception.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const existing = JSON.parse(readFileSync(new URL('./fixed-sleeps.json', import.meta.url), 'utf8'))
const fixedSleep = /\bawait\s+sleep\s*\(\s*(?:\d[\d_]*(?:\.[\d_]*)?(?:[eE][+-]?[\d_]+)?|\.\d[\d_]*|0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+)\s*\)/g

export function unexplainedSleeps(file, source) {
  const lines = source.split('\n'), left = [...(existing[file] ?? [])], bad = []
  for (const { index } of source.matchAll(fixedSleep)) {
    const line = source.slice(0, index).split('\n').length - 1
    const code = lines[line].trim()
    const prefix = source.slice(source.lastIndexOf('\n', index - 1) + 1, index)
    if (/^\s*\/\//.test(prefix) || /^\s*\*/.test(prefix)) continue
    if (/\/\/\s*sleep:[ \t]*\S/.test(code) || /^\s*\/\/\s*sleep:[ \t]*\S/.test(lines[line - 1] ?? '')) continue
    const key = createHash('sha256').update(code).digest('hex').slice(0, 12)
    const allowed = left.indexOf(key)
    if (allowed >= 0) left.splice(allowed, 1)
    else bad.push(`${file}:${line + 1}: wait for a condition, or explain the fixed sleep in a // sleep: comment`)
  }
  // Once a wait goes away, putting it back must need a reason too.
  if (left.length) bad.push(`${file}: remove unused entries from e2e/fixed-sleeps.json: ${left.join(', ')}`)
  return bad
}
