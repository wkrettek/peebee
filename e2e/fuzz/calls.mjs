// Makes every call with odd values in the address and the body, one after another and at the same time.
//   e2e/run.sh calls [--for SECONDS] [--seed N]
// The calls are those in access.mjs, and the names of what they take are read from the server's code, so new
// ones are tried by themselves. Nothing may crash, answer 500, hang or send what isn't JSON as JSON. And whatever
// anyone asks, what a player needs to know about each film is still there.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CALLS } from '../access.mjs'
import { NOWHERE, PASS, readyServer } from '../lib.mjs'

const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60)
let state = seed
const next = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
const below = n => Math.floor(next() * n), pick = a => a[below(a.length)], often = n => below(n) > 0

const folder = join(import.meta.dirname, '../../server')
const code = readdirSync(folder, { withFileTypes: true }).filter(f => f.isFile() && f.name.endsWith('.blood')).map(({ name: f }) => readFileSync(join(folder, f), 'utf8').replace(/^test "[^]*?^\}/gm, '')).join('\n')
const named = how => [...new Set([...code.matchAll(how)].map(m => m[1]))]
const asked = named(/\.q(?:_int|_id|_is|_all)?\("(\w+)"/g).concat(named(/\bnumber\(a, "(\w+)"/g)), told = named(/(?:get_view|field|words|yes|many|flag|asked_number|asked_flag|track|text)\((?:\w+, )*"([A-Z]\w+)"/g)
if (asked.length < 40 || told.length < 40) throw Error(`only ${asked.length} and ${told.length} names found: has the way they are written changed?`)

const { server, admin } = await readyServer()
const film = (await admin.movie('Long Drift')).Id, show = (await admin.show()).Id, views = (await admin.get('/UserViews')).json.Items.map(v => v.Id)
await admin.post('/Users/New', { Name: 'guest', Password: PASS }); const guest = await admin.as('guest', 'guest')

const whole = ['0', '-1', '1', '2', '99', '2147483647', '2147483648', '-2147483649', '4294967296', '9223372036854775807', '-9223372036854775808', '9223372036854775808', '-9223372036854775809', '18446744073709551615', '1'.repeat(400)]
const texts = ['', ' ', '*', '!', '-', ':', 'true', 'false', 'null', 'x', '%', '%00', '\0', '\u202e', 'É', '東京', '\ud83d\ude00', 'a'.repeat(5000), ',', ',,,', '../../etc/passwd', "'; DROP TABLE users; --", '<b>', '"', '\\', '\n', 'NaN', '1e400', '0x10', 'Movie', 'Series,Episode', 'SortName', 'DateCreated,Random', 'Descending', 'IsPlayed', 'h264', 'copy', 'Encode', '2020-13-45T99:99:99Z', '9999-12-31T23:59:59Z', '0000-01-01T00:00:00Z', '1970-01-01T00:00:00.123456789123Z']
const ids = () => pick([film, show, ...views, NOWHERE, admin.userId, guest.userId, 'f'.repeat(32), film.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')])
const loose = () => pick([() => pick(whole), () => pick(whole), () => pick(texts), ids, () => Array.from({ length: below(30) }, ids).join(',')])()
const value = deep => pick([() => pick(whole.slice(0, 14).map(n => new Raw(n))), () => new Raw(pick(['1.5', '-0', '1e308', '1e400', '1e-400', '0.1e1'])), () => pick(texts), ids, () => pick([true, false, null]), () => deep > 3 ? null : Array.from({ length: below(5) }, () => value(deep + 1)), () => deep > 3 ? {} : object(deep + 1)])()
class Raw { constructor(text) { this.text = text } }
const object = deep => new Map(Array.from({ length: below(12) }, () => [pick(told), value(deep)]))
const json = v => v instanceof Raw ? v.text : v instanceof Map ? `{${[...v].map(([k, x]) => `${JSON.stringify(k)}:${json(x)}`)}}` : Array.isArray(v) ? `[${v.map(json)}]` : JSON.stringify(v)
/// A profile like a real one, so that what is inside is read too.
const device = () => { const list = f => Array.from({ length: 1 + below(3) }, () => new Map(Object.entries(f()).map(([k, v]) => [k, often(6) ? v : value(2)]))); return new Map([['MaxStreamingBitrate', value(3)],
  ['DirectPlayProfiles', list(() => ({ Container: pick(['mp4,mkv', '', 'mkv']), Type: 'Video', VideoCodec: pick(['h264', '', '-h264']), AudioCodec: 'aac' }))],
  ['TranscodingProfiles', list(() => ({ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: pick(['2', '-1', '99999999999999999999']) }))],
  ['CodecProfiles', list(() => ({ Type: 'Video', Codec: 'h264', Conditions: list(() => ({ Condition: pick(['LessThanEqual', 'EqualsAny', 'NotEquals', 'GreaterThanEqual']), Property: pick(['Width', 'Height', 'VideoLevel', 'VideoBitrate', 'RefFrames']), Value: pick(whole), IsRequired: true })) }))],
  ['SubtitleProfiles', list(() => ({ Format: pick(['vtt', 'srt', 'pgssub']), Method: pick(['External', 'Encode', 'Hls']) }))]]) }
const body = () => { const o = object(0); if (!often(3)) o.set('DeviceProfile', device()); if (often(3)) o.set('ItemId', film); return often(12) ? json(o) : pick(['', '{', '[]', 'null', '"x"', '1', '['.repeat(100000), '{"a":'.repeat(20000), '\ufeff{}', '{"ItemId":1,"ItemId":2}']) }

const calls = Object.entries(CALLS).filter(([c, { dry }]) => !dry && !/logout|activeencodings|startup|^DELETE|users\/(new|password|\*\/password|authenticatebyname)|^POST library/.test(c))
// These change what the others need, so they come with a name that nothing has.
const risky = [['POST users/new', '/Users/New'], ['POST users/authenticatebyname', '/Users/AuthenticateByName'], ['DELETE library/virtualfolders', '/Library/VirtualFolders?name=none'], ['DELETE videos/activeencodings', '/Videos/ActiveEncodings'], ['POST library/virtualfolders', '/Library/VirtualFolders?name=&']]
const seen = {}, bad = new Map()
async function one() {
  const [call, at] = often(15) ? (([c, r]) => [c, r.at({ film: often(6) ? film : ids(), show: often(6) ? show : ids(), me: admin.userId, none: NOWHERE })])(pick(calls)) : pick(risky)
  const method = call.split(' ')[0], more = Array.from({ length: below(7) }, () => `${pick(asked)}=${encodeURIComponent(loose())}`).concat(often(8) ? [] : `fields=${encodeURIComponent(pick(texts))}`).join('&')
  const path = `${at}${more && (at.includes('?') ? '&' : '?')}${more}`, sent = method === 'POST' && call !== 'POST users/authenticatebyname' ? body() : undefined, who = often(4) ? admin : guest
  const r = await fetch(server.url + path, { method, redirect: 'manual', signal: AbortSignal.timeout(20000), headers: { Authorization: `MediaBrowser Client="f", Device="f", DeviceId="fuzz", Version="1", Token="${who.token}"`, 'Content-Type': 'application/json' }, body: sent }).then(async r => ({ status: r.status, type: r.headers.get('content-type') ?? '', text: await r.text() }), e => ({ status: 0, type: '', text: `${e.cause ?? e}` }))
  seen[r.status] = (seen[r.status] ?? 0) + 1
  let why = r.status === 0 || r.status === 500 ? `${r.status || 'no'} answer ${r.status ? '' : r.text}` : ''
  if (r.type.includes('json') && r.text) try { JSON.parse(r.text) } catch (e) { why = `broken JSON: ${e.message}` }
  if (why && server.running && (bad.get(call) ?? 0) < 2) { bad.set(call, (bad.get(call) ?? 0) + 1); console.log(`${why}\n  ${method} ${path.slice(0, 700)}\n  ${(sent ?? '').slice(0, 500)}`) }
  last[slot++ % last.length] = `${method} ${path.slice(0, 700)}  ${(sent ?? '').slice(0, 1500)}`
}
const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
/// What is missing in the answers that players start from. Answers are kept until something changes, so a new picture
/// afterwards has them all made again, by whichever call comes first.
async function spoiled() {
  for (const { Id, Name } of (await admin.movies()).Items) for (const who of [admin, guest]) { const i = await who.item(Id), gone = ['Path', 'MediaSources', 'MediaStreams', 'CanDownload', 'UserData'].filter(k => i?.[k] === undefined); if (gone.length) return `${Name} has no ${gone.join(', ')} any more` }
  const r = await admin.call('POST', `/Items/${film}/Images/Primary`, dot, { raw: true, headers: { 'Content-Type': 'image/png' } }); if (r.status !== 204) return `a new picture is ${r.status}`
}
const last = Array(8); let slot = 0, made = 0
const end = Date.now() + seconds * 1000
await Promise.all(Array.from({ length: 4 }, async () => { while (Date.now() < end && server.running && !bad.size) { for (let i = 0; i < 100 && server.running; i++) { await one(); made++ } const why = server.running && await spoiled().catch(e => `${e}`); if (why && !bad.size) { bad.set('films', 1); console.log(`${why}\nThe last calls:\n${last.join('\n')}`) } } }))
if (!server.running) console.log(`it stopped with ${server.proc.exitCode ?? server.proc.signalCode}:\n${server.log.slice(-6000)}\nThe last calls:\n${last.join('\n')}`)
console.log(`${made} calls with --seed ${seed}. Answers: ${Object.entries(seen).map(([c, n]) => `${c} ${n} times`).join(', ')}`)
const ok = server.running && !bad.size
if (server.running) await server.close()
process.exit(ok ? 0 : 1)
