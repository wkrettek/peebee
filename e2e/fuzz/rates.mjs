// Viewers of converted films whose quality changes from piece to piece (HLS-3230), a few at a time: each walks through a
// film, asks for the next piece at another rate now and then, goes back to a rate that it had, jumps, asks for two pieces
// at once, and hangs up in the middle of an answer. Whatever a viewer got on the way has to be one film: every picture
// once and in its place, and no hole in the sound where the rate changed. One viewer has one ffmpeg, and at the end there
// is none, and no file.
//   e2e/run.sh rates [--for SECONDS] [--seed N] [--viewers N] [--plain]
// With --plain nobody says Joined=1, which has to be found: a control.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.TARGET = 'peebee'
const { Api, PASS, addLibrary, finishSetup, scan, sleep, until } = await import('../lib.mjs')
const { Server } = await import('../server.mjs'), { film } = await import('../films.mjs')
const option = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? usual : +process.argv[i + 1] }
const seed = option('seed', Date.now() % 1e9), seconds = option('for', 60), viewers = option('viewers', 2), plain = process.argv.includes('--plain')
/// Each viewer has a chance of its own, so that what one does doesn't depend on the others.
const chance = from => { let state = from; return n => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return Math.floor(((t ^ t >>> 14) >>> 0) / 4294967296 * n) } }

// One whose sound is copied, and one whose sound is converted too.
const KINDS = { Swift: 'mp4', Finch: 'webm' }, dir = mkdtempSync(join(tmpdir(), 'rates-')), RATES = [150000, 300000, 600000, 1200000]
for (const [t, kind] of Object.entries(KINDS)) { mkdirSync(join(dir, t)); execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', film(kind === 'webm' ? 'long.webm' : 'long.mp4'), '-map', '0', '-c', 'copy', join(dir, t, `${t}.${kind}`)]) }
const server = await Server.fresh(); await finishSetup(server.url); const api = await new Api(server.url).as('rates'); await api.post('/Peebee/Protocol', { On: true }); await addLibrary(api, 'Films', 'movies', dir)
await scan(api, 'the films', async () => (await api.movies()).Items.filter(i => i.RunTimeTicks).length === Object.keys(KINDS).length); const films = (await api.movies()).Items
/// The ffmpegs that make pieces of our films.
const encoders = () => { try { return execFileSync('pgrep', ['-a', 'ffmpeg'], { encoding: 'utf8' }).split('\n').filter(l => l.includes(dir)) } catch { return [] } }

let walks = 0, pieces = 0, changes = 0, returns = 0, hangs = 0, faults = 0, most = 0, slowest = 0
const until_ = Date.now() + seconds * 1000

async function viewer(n) {
  const below = chance(seed + n * 7919), pick = a => a[below(a.length)], name = `viewer${n}`; await api.post('/Users/New', { Name: name, Password: PASS }); const me = await new Api(server.url).as(name, name, PASS)
  for (let walk = 0; Date.now() < until_; walk++) {
    const { Id, Name } = pick(films), info = (await me.post(`/Items/${Id}/PlaybackInfo?userId=${me.userId}`, { MaxStreamingBitrate: 1500000, DeviceProfile: { MaxStreamingBitrate: 1500000, DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', Type: 'Video', Protocol: 'hls', Context: 'Streaming', VideoCodec: 'h264', AudioCodec: 'aac', MaxAudioChannels: '2' }], CodecProfiles: [{ Type: 'Video', Conditions: [{ Condition: 'LessThanEqual', Property: 'Width', Value: '320', IsRequired: false }] }] } })).json
    const read = async p => { const { text } = await me.get(p), base = new URL(p, 'http://x'); return text.split('\n').filter(l => l && !l.startsWith('#')).map(l => { const u = new URL(l, base); return u.pathname + u.search }) }
    const main = (await read(info.MediaSources[0].TranscodingUrl))[0], long = [...(await me.get(main)).text.matchAll(/#EXTINF:([\d.]+)/g)].map(m => +m[1]), all = await read(main), did = [], got = []
    let at = below(all.length - 14), rate = pick(RATES); const from = at, had = new Set([rate]), length = 4 + below(9)
    const ask = async (i, joined) => {
      const u = new URL(all[i], 'http://x'); u.searchParams.set('VideoBitrate', rate); u.searchParams.set('Follows', '1'); if (joined && !plain) u.searchParams.set('Joined', '1'); const began = Date.now(), r = await me.get(u.pathname + u.search)
      slowest = Math.max(slowest, Date.now() - began); if (r.status !== 200) throw Error(`piece ${i}: ${r.status}`); return r.buf
    }
    const fault = (what, more = '') => { faults++; console.log(`✖ ${Name}, viewer ${n}, walk ${walk}: ${what}\n    ${did.join(', ')} ${more}`) }
    try {
      for (let k = 0; k < length; k++, at++) {
        const joined = k > 0 && below(3) === 0
        if (joined) { const next = pick(RATES.filter(r => r !== rate)); if (had.has(next)) returns++; had.add(next); rate = next; changes++ }
        did.push(`${at}${joined ? `@${rate / 1000}k` : k ? '' : ` from ${rate / 1000}k`}`)
        // Somebody hangs up while the piece is made, and asks for the same one again.
        if (below(6) === 0) { hangs++; did.push('(hung up)'); const u = new URL(all[at], server.url); u.searchParams.set('VideoBitrate', rate); u.searchParams.set('Follows', '1'); if (joined && !plain) u.searchParams.set('Joined', '1'); await fetch(u, { headers: { Authorization: `MediaBrowser Token="${me.token}", DeviceId="${name}"` }, signal: AbortSignal.timeout(20 + below(400)) }).then(r => r.arrayBuffer()).catch(() => {}) }
        // The app asks for the one after it at the same time, but only at the same rate.
        if (below(3) === 0 && k + 1 < length) { got.push(...await Promise.all([ask(at, joined), ask(at + 1, false)])); at++; k++; did.push(`+${at}`); pieces += 2 } else { got.push(await ask(at, joined)); pieces++ }
        if (below(4) === 0) await sleep(below(700))
      }
      most = Math.max(most, encoders().length)
      const f = join(dir, `walk-${n}.ts`); writeFileSync(f, Buffer.concat(got))
      const times = kind => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', kind, '-show_entries', 'packet=pts_time', '-of', 'json', f], { maxBuffer: 1 << 28 })).packets.map(p => +p.pts_time).sort((a, b) => a - b), v = times('v'), a = times('a'); rmSync(f)
      const wrong = v.findIndex((t, i) => Math.abs(t - v[0] - i / 24) > 0.012); if (wrong >= 0) fault(`picture ${wrong} of ${v.length} is at ${(v[wrong] - v[0]).toFixed(3)} s, not ${(wrong / 24).toFixed(3)}`)
      const holes = a.slice(1).map((t, i) => [t, t - a[i]]).filter(([, gap]) => gap > 0.03); if (holes.length) fault(`${holes.length} holes in the sound`, holes.slice(0, 4).map(([t, g]) => (() => { let i = from, left = t - v[0] + 0.05; while (left > long[i]) left -= long[i++]; return `${(g * 1000).toFixed(0)} ms where ${i} begins` })()).join(', '))
      if (Math.abs(a[0] - v[0]) > 0.3) fault(`the sound begins ${(a[0] - v[0]).toFixed(2)} s beside the picture`)
      walks++
    } catch (e) { fault(e.message) }
    await me.call('DELETE', `/Videos/ActiveEncodings?deviceId=${name}&playSessionId=${info.PlaySessionId}`)
  }
}
console.log(`rates: seed ${seed}${plain ? ', nobody says Joined=1' : ''}`)
const watch = setInterval(() => { most = Math.max(most, encoders().length) }, 200)
await Promise.all(Array.from({ length: viewers }, (_, n) => viewer(n))); clearInterval(watch)
await until('the last ffmpeg to end', () => encoders().length === 0, 5000).catch(() => { faults++; console.log(`✖ ${encoders().length} ffmpegs stay`) })
const store = join(server.dir, 'transcodes'), left = existsSync(store) ? readdirSync(store) : []; if (left.length) { faults++; console.log(`✖ ${left.length} folders stay in transcodes`) }
console.log(`rates: ${viewers} viewers, ${walks} walks, ${pieces} pieces, ${changes} changes of the rate, ${returns} back to one from before, ${hangs} hung up, at most ${most} ffmpegs at once, the slowest piece after ${slowest} ms, ${faults} faults`)
await server.stop(); rmSync(dir, { recursive: true, force: true }); process.exit(faults ? 1 : 0)
