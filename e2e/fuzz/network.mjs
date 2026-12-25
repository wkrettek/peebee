// Sends broken and odd requests, and watches what comes back and what everyone else notices.
//   e2e/run.sh network [--for SECONDS] [--seed N]
// Each round sends a few requests on one connection, all at once and then the same bytes in random pieces.
// How bytes arrive must make no difference. Nothing may crash, answer 500 or make another viewer wait.
import net from 'node:net'
import { readFileSync } from 'node:fs'
import { Api, NOWHERE, finishSetup, sleep } from '../lib.mjs'
import { Server } from '../server.mjs'

const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60)
let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)], often = n => below(n) > 0

const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('fuzz')
const sign = `Authorization: MediaBrowser Client="f", Device="f", DeviceId="fuzz", Version="1", Token="${api.token}"\r\n`
const chunk = b => { let out = ''; for (let at = 0; at < b.length;) { const n = 1 + below(pick([1, 5, 40, b.length])), part = b.slice(at, at + n); out += `${pick(['', '0', '000'])}${part.length.toString(16)}${pick(['', '', ';a=b', ';a="\\""'])}\r\n${part}\r\n`; at += n } return `${out}0\r\n${pick(['', '', 'X-Trailer: 1\r\n'])}\r\n` }
const deep = n => '['.repeat(n) + ']'.repeat(n)
const bodies = () => pick(['', '{}', '[]', 'null', '1e999', '{"ItemId":1}', '{"ItemId":null,"PositionTicks":"x"}', `{"ItemId":"${NOWHERE}","PositionTicks":${pick(['1', '-1', '1e30', '99999999999999999999'])}}`, '{"a":"\\ud800"}', '{"a":"\0"}', deep(10), deep(3000), `{"a":"${'x'.repeat(below(60000))}"}`, '{"DeviceProfile":[]}', '{"SubtitleMode":{}}', '\xff\xfe{}'])
const posts = ['/Sessions/Playing', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped', '/Users/Configuration', '/Sessions/Capabilities/Full', `/Items/${NOWHERE}/PlaybackInfo`, '/DisplayPreferences/x?client=f', '/Library/VirtualFolders?name=&collectionType=movies', '/Environment/ValidatePath', `/Items/${NOWHERE}/Images/Primary`, '/No/Such']
const gets = ['/System/Ping', '/System/Info/Public', '/Items', '/Users/Me', '/', '/%', '/%00', '/%2e%2e/%2e%2e/etc/passwd', '//', '/Items?ids=%zz', '/Items?limit=99999999999999999999', '/socket', '/web/%2e%2e', `/${'a'.repeat(below(40000))}`]

/// One request, usually whole and sometimes wrong. `last` when what follows can't be made sense of.
function request() {
  const post = below(2), b = post ? bodies() : '', chunked = post && below(2)
  let line = `${post ? 'POST' : pick(['GET', 'GET', 'HEAD', 'DELETE', 'OPTIONS', 'BREW'])} ${pick(post ? posts : gets)} HTTP/1.${often(12) ? 1 : 0}`
  let head = `Host: x\r\n${often(6) ? sign : ''}${often(8) ? '' : `Range: bytes=${pick(['0-', '-', '5-1', '-0', '0-0,2-3', '18446744073709551615-'])}\r\n`}${often(8) ? '' : `X-Long: ${'y'.repeat(below(40000))}\r\n`}${often(20) ? '' : 'Expect: 100-continue\r\n'}`
  let size = chunked ? 'Transfer-Encoding: chunked\r\n' : post || !often(9) ? `Content-Length: ${Buffer.byteLength(b, 'latin1')}\r\n` : '', body = chunked ? chunk(b) : b
  if (!often(5)) [() => { size += 'Content-Length: 3\r\n' }, () => { size += 'Transfer-Encoding: chunked\r\n' }, () => { size = pick(['Content-Length: -1\r\n', 'Content-Length: +2\r\n', 'Content-Length: 0x2\r\n', 'Content-Length: 1, 1\r\n', 'Content-Length: 18446744073709551616\r\n', 'Transfer-Encoding: gzip, chunked\r\n', 'Transfer-Encoding: xchunked\r\n', 'Transfer-Encoding : chunked\r\n', 'Transfer-Encoding:\r\n chunked\r\n']) },
    () => { line = line.replace(' HTTP/1', pick(['  HTTP/1', '\tHTTP/1', ' http/1', ' HTTP/9', ''])) }, () => { head = head.replaceAll('\r\n', '\n') }, () => { head += pick([': x\r\n', 'a b: x\r\n', 'A\0: x\r\n', 'A: \0\r\n', ' folded\r\n', 'Host: y\r\n']) }, () => { body = body.slice(0, below(body.length + 1)) }, () => { if (chunked) body = pick(['g\r\n', 'ffffffffffffffffff\r\n', '-1\r\n', '5\r\nabc', '3\nabc\n0\n\n', '3\r\nabcd\r\n0\r\n\r\n']) + body }][below(8)]()
  return `${line}\r\n${head}${size}\r\n${body}`
}
/// The answers' first lines, however the pieces fall. The connection ends by itself, or after a quiet moment.
const send = (bytes, pieces) => new Promise(done => {
  const got = [], s = net.connect({ port: server.port, host: '127.0.0.1', noDelay: true }, async () => { for (const p of pieces) { if (s.destroyed) return; s.write(p); if (pieces.length > 1) await new Promise(setImmediate) } s.end() })
  s.on('data', d => got.push(d)); s.on('error', () => {}); s.setTimeout(5000, () => { got.push(Buffer.from('HTTP/1.1 HANG\r\n')); s.destroy() })
  s.on('close', () => done([...Buffer.concat(got).toString('latin1').matchAll(/HTTP\/1\.1 (\d{3}|HANG)/g)].map(m => m[1]).filter(c => c !== '100')))
})
function cut(bytes) {
  const at = new Set(); for (let n = 1 + below(pick([3, 40])); n; n--) at.add(below(bytes.length + 1))
  const ends = [...at, bytes.length].sort((a, b) => a - b); let from = 0
  return ends.map(to => { const p = bytes.subarray(from, to); from = to; return p }).filter(p => p.length)
}

const refusal = c => ['400', '431', '501', '505'].includes(c) ? 'refused' : c
const seen = {}, bad = [], fail = (why, round, bytes) => { bad.push(why); console.log(`${why}\n  round ${round} of seed ${seed}: ${JSON.stringify(bytes.toString('latin1').slice(0, 600))}`) }
const memory = () => +readFileSync(`/proc/${server.proc.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1] / 1024
const end = Date.now() + seconds * 1000; let round = 0, worst = 0, watching = true
const watcher = (async () => { while (watching && server.running) { const t = performance.now(); await fetch(`${server.url}/System/Ping`).then(r => r.text()).catch(() => {}); worst = Math.max(worst, performance.now() - t); await sleep(20) } })()
while (Date.now() < end && bad.length < 10) {
  round++
  const bytes = Buffer.from(Array.from({ length: 1 + below(4) }, request).join(''), 'latin1')
  const whole = await send(bytes, [bytes]), split = await send(bytes, cut(bytes))
  for (const c of whole) seen[c] = (seen[c] ?? 0) + 1
  if (!server.running) { fail(`it stopped: ${server.log}`, round, bytes); break }
  if (whole.some(c => c === 'HANG' || c === '500') || split.some(c => c === 'HANG' || c === '500')) fail(`answers ${whole} and ${split}`, round, bytes)
  // What is wrong in two ways may be refused for either. After that the connection ends.
  else if (`${whole.map(refusal)}` !== `${split.map(refusal)}`) fail(`all at once ${whole || 'nothing'}, in pieces ${split || 'nothing'}`, round, bytes)
}
watching = false; await watcher
console.log(`${round} rounds with --seed ${seed}. Answers: ${Object.entries(seen).map(([c, n]) => `${c} ${n} times`).join(', ')}. Longest ping ${worst.toFixed(0)} ms, memory ${server.running ? memory().toFixed(0) : '-'} MB`)
if (server.running) await server.close()
process.exit(bad.length ? 1 : 0)
