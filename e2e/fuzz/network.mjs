// Sends broken and odd requests, and watches what comes back and what everyone else notices.
//   e2e/run.sh network [--for SECONDS] [--seed N] [--behind nginx|caddy]
// Each round sends a few requests on one connection, all at once and then the same bytes in random pieces.
// How bytes arrive must make no difference. Nothing may crash, answer 500 or make another viewer wait.
// Behind another program, which sends many people's requests on over the same connections, nobody may get an
// answer that was meant for somebody else. That happens when the two disagree on where a request ends.
import net from 'node:net'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Api, NOWHERE, finishSetup, sleep } from '../lib.mjs'
import { Server } from '../server.mjs'

const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60)
let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)], often = n => below(n) > 0

const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('fuzz')
const front = process.argv.includes('--behind') ? process.argv[process.argv.indexOf('--behind') + 1] : ''
let port = server.port, before
if (front) {
  const dir = mkdtempSync(join(tmpdir(), 'front-')); port = await new Promise(ok => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)) }) })
  const [file, text, args] = { nginx: ['nginx.conf', `daemon off; master_process off; pid ${dir}/pid; error_log ${dir}/log; events {} http { access_log off; client_body_temp_path ${dir}/a; proxy_temp_path ${dir}/b; fastcgi_temp_path ${dir}/c; uwsgi_temp_path ${dir}/d; scgi_temp_path ${dir}/e;
    upstream peebee { server 127.0.0.1:${server.port}; keepalive 4; } server { listen 127.0.0.1:${port}; location / { proxy_pass http://peebee; proxy_http_version 1.1; proxy_set_header Connection ""; proxy_request_buffering off; proxy_ignore_client_abort on; } } }`, ['-c', `${dir}/nginx.conf`, '-e', `${dir}/log`]],
  caddy: ['Caddyfile', `{\n admin off\n auto_https off\n}\nhttp://:${port} {\n bind 127.0.0.1\n reverse_proxy 127.0.0.1:${server.port}\n}\n`, ['run', '--config', `${dir}/Caddyfile`, '--adapter', 'caddyfile']] }[front]
  writeFileSync(join(dir, file), text); before = spawn(front, args, { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HOME: dir } }); let said = ''; before.stderr.on('data', d => { said = (said + d).slice(-3000) })
  // Caddy 2.6.2 ends by itself now and then, over `Expect: 100-continue`. That isn't ours, and the run is worth nothing from then on.
  before.on('exit', code => { if (watching) { console.log(`${front} ended by itself (${code}): ${said.match(/panic: .*/)?.[0] ?? said.slice(-300)}`); process.exit(2) } })
  for (let i = 0; ; i++) { if (await fetch(`http://127.0.0.1:${port}/System/Ping`).then(r => r.ok, () => false)) break; if (i > 50) throw Error(`${front} did not start: ${said}`); await sleep(100) }
}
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
  const got = [], s = net.connect({ port, host: '127.0.0.1', noDelay: true }, async () => { for (const p of pieces) { if (s.destroyed) return; s.write(p); if (pieces.length > 1) await new Promise(setImmediate) } if (!front) s.end() })
  s.on('data', d => got.push(d)); s.on('error', () => {}); s.setTimeout(front ? 250 : 5000, () => { if (!front) got.push(Buffer.from('HTTP/1.1 HANG\r\n')); s.destroy() })
  s.on('close', () => done([...Buffer.concat(got).toString('latin1').matchAll(/HTTP\/1\.1 (\d{3}|HANG)/g)].map(m => m[1]).filter(c => c !== '100')))
})
function cut(bytes) {
  const at = new Set(); for (let n = 1 + below(pick([3, 40])); n; n--) at.add(below(bytes.length + 1))
  const ends = [...at, bytes.length].sort((a, b) => a - b); let from = 0
  return ends.map(to => { const p = bytes.subarray(from, to); from = to; return p }).filter(p => p.length)
}

// Caddy gives up on a request when its sender hangs up, so behind it the last one asks for the end instead.
const LAST = 'GET /System/Ping HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'
// Each message has a number of its own.
const same = said => `${said}`.replace(/"MessageId":"[0-9a-f]+"/g, '"MessageId":""')
const refusal = c => ['400', '431', '501', '505'].includes(c) ? 'refused' : c
/// What an app might say on its WebSocket: mostly what is right, in frames that may be anything.
const SOCKET = Buffer.from(`GET /socket?ApiKey=${api.token} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`)
function frame() {
  const say = pick(['{"MessageType":"KeepAlive"}', '{"MessageType":"KeepAlive"}', '{"MessageType":"SessionsStart","Data":"0,1500"}', '{}', '', '[', deep(3000), '{"MessageType":7}', '\xff\xfe', 'x'.repeat(below(70000))])
  const body = Buffer.from(say, 'latin1'), op = often(6) ? pick([1, 1, 1, 9]) : below(16), said = often(15) ? body.length : pick([125, 126, 65535, 65536, 65537, 2 ** 31, 2 ** 53 - 1]), key = often(20) ? Buffer.from([below(256), below(256), below(256), below(256)]) : null
  const wide = often(15) ? said < 126 ? 0 : said < 65536 ? 2 : 8 : pick([2, 8]), size = Buffer.alloc(wide); if (wide === 2) size.writeUInt16BE(said & 65535); if (wide === 8) size.writeBigUInt64BE(BigInt(said))
  const first = (often(8) ? 128 : 0) | (often(25) ? 0 : 1 + below(7) << 4) | op, second = (key ? 128 : 0) | (wide === 2 ? 126 : wide === 8 ? 127 : said & 127)
  return Buffer.concat([Buffer.from([first, second]), size, key ?? Buffer.alloc(0), key ? body.map((b, i) => b ^ key[i & 3]) : body])
}
/// What comes back: the status, and each frame's kind and text. It waits for the rest of a frame that says it is
/// longer than it is, which is right, and has to do so however the bytes came.
const talk = pieces => new Promise(done => {
  let got = Buffer.alloc(0), waits = false
  const s = net.connect({ port, host: '127.0.0.1', noDelay: true }, async () => { for (const p of pieces) { if (s.destroyed) return; s.write(p); if (pieces.length > 1) await new Promise(setImmediate) } })
  s.on('data', d => { got = Buffer.concat([got, d]) }); s.on('error', () => {}); s.setTimeout(300, () => { waits = true; s.destroy() })
  s.on('close', () => {
    let at = got.indexOf('\r\n\r\n') + 4; const out = [got.subarray(9, 12).toString()]
    while (at + 2 <= got.length) { let n = got[at + 1] & 127, from = at + 2; if (n === 126) { n = got.readUInt16BE(from); from += 2 } else if (n === 127) { n = Number(got.readBigUInt64BE(from)); from += 8 } const text = got.subarray(from, from + n); out.push(`${got[at] & 15}:${(got[at] & 15) === 8 ? text.toString('hex') : text.toString('latin1')}`); at = from + n }
    done(waits ? [...out, 'waits'] : out)
  })
})
const CLOSE = Buffer.from([0x88, 0x82, 0, 0, 0, 0, 3, 232])

const spoken = {}, seen = {}, bad = [], fail = (why, round, bytes) => { bad.push(why); console.log(`${why}\n  round ${round} of seed ${seed}: ${JSON.stringify(bytes.toString('latin1').slice(0, 600))}`) }
const memory = () => +readFileSync(`/proc/${server.proc.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1] / 1024
const end = Date.now() + seconds * 1000; let sockets = 0, round = 0, worst = 0, watching = true
// Someone else, who can tell each answer from any other.
const watcher = async (_, who) => { for (let n = 0; watching && server.running; n++) {
  const t = performance.now(), mark = `w${who}n${n}`, r = await fetch(`http://127.0.0.1:${port}/DisplayPreferences/x?client=${mark}&ApiKey=${api.token}`).then(async r => ({ status: r.status, text: await r.text() }), () => ({}))
  worst = Math.max(worst, performance.now() - t); asked++
  if (r.status !== 200 || !r.text.includes(`"${mark}"`)) fail(`someone else asked for ${mark} and got ${r.status}: ${r.text}`, round, Buffer.from(''))
  await sleep(front ? 1 : 20)
} }
let asked = 0; const watchers = Promise.all(Array.from({ length: front ? 4 : 1 }, watcher))
while (Date.now() < end && bad.length < 10) {
  round++
  if (!front && !often(5)) {
    // The frames go out after the sign-in has been answered, or together with it.
    const bytes = Buffer.concat([SOCKET, ...Array.from({ length: 1 + below(8) }, frame), CLOSE]), whole = await talk([bytes]), split = await talk(cut(bytes)); sockets++
    if (!server.running) { fail(`it stopped: ${server.log}`, round, bytes); break }
    if (whole[0] !== '101' || split[0] !== '101') fail(`the socket answers ${whole.join().slice(0, 200)} and ${split.join().slice(0, 200)}`, round, bytes)
    else if (same(whole) !== same(split)) fail(`the socket says all at once ${whole.join().slice(-300)}, in pieces ${split.join().slice(-300)}`, round, bytes)
    for (const f of whole.slice(1)) { const k = f === 'waits' ? 'nothing more' : f.startsWith('8:') ? `hung up ${parseInt(f.slice(2, 6), 16)}` : { 1: 'text', 10: 'pong' }[f.split(':')[0]] ?? f.split(':')[0]; spoken[k] = (spoken[k] ?? 0) + 1 }
    continue
  }
  const bytes = Buffer.from(Array.from({ length: 1 + below(4) }, request).join('') + (front ? LAST : ''), 'latin1')
  const whole = await send(bytes, [bytes]), split = await send(bytes, cut(bytes))
  for (const c of whole) seen[c] = (seen[c] ?? 0) + 1
  if (!server.running) { fail(`it stopped: ${server.log}`, round, bytes); break }
  // What the program in front refuses, and when, is its own business.
  if (front) { if (process.env.SHOW502 && whole.includes('502')) console.log(whole.join(), JSON.stringify(bytes.toString('latin1').replace(/(.)\1{50,}/g, '$1…').replaceAll(sign, '').slice(0, 900))); continue }
  if (whole.some(c => c === 'HANG' || c === '500') || split.some(c => c === 'HANG' || c === '500')) fail(`answers ${whole} and ${split}`, round, bytes)
  // What is wrong in two ways may be refused for either. After that the connection ends.
  else if (`${whole.map(refusal)}` !== `${split.map(refusal)}`) fail(`all at once ${whole || 'nothing'}, in pieces ${split || 'nothing'}`, round, bytes)
}
watching = false; await watchers; before?.kill()
console.log(`${round} rounds with --seed ${seed}. ${sockets} of them on a socket, which said ${Object.entries(spoken).map(([c, n]) => `${c} ${n} times`).join(', ')}. Answers: ${Object.entries(seen).map(([c, n]) => `${c} ${n} times`).join(', ')}. Someone else asked ${asked} times and waited ${worst.toFixed(0)} ms at most, memory ${server.running ? memory().toFixed(0) : '-'} MB`)
if (server.running) await server.close()
process.exit(bad.length ? 1 : 0)
