// Plays films of every kind for real, as several kinds of device, and looks at what comes out.
//   e2e/run.sh play [--order ordered|seek|random] [--seed N] [--keep FOLDER] [NAME ...]
// Only films or devices with NAME in theirs, if there are any. --keep saves the pieces of each stream.
// Each film shows its own time: the picture has the second it is in as black and white blocks, and the sound has a
// tone for each. So the pieces of a stream, asked for in a random order, can be put together and checked: every
// second is there, in its place, with its sound. A subtitle says the second it belongs to, and one that is a picture is
// a box whose place says so. Beside the one that is asked for lies another, 7 s off, which must never be seen.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Server } from '../server.mjs'
import { Api, addLibrary, finishSetup, probe, scan } from '../lib.mjs'
import { sup } from '../boxes.mjs'

const args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1] }
const order = flag('--order', 'random'), keep = flag('--keep', ''), seed = +flag('--seed', Date.now() % 1e6), LONG = 20, RATE = 48000
let r = seed >>> 0; const random = n => { r = (r + 0x6D2B79F5) >>> 0; let t = r; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) % n }
const tmp = mkdtempSync(join(tmpdir(), 'play-')), at = (...p) => join(tmp, ...p); process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))
const ff = (...a) => { const p = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a], { maxBuffer: 1 << 30, timeout: 60000 }); if (p.status !== 0) throw Error(`ffmpeg ${a.join(' ')}: ${p.error?.code ?? ''} ${p.stderr}`); return p.stdout }

// --- The films ---

const tone = s => 500 + s * 125
/// `fps` pictures a second of 8 blocks each. The first five are the second, the largest first, then three that are always black, white, black.
function clock(fps) {
  const b = Buffer.alloc(Math.round(LONG * fps) * 8)
  for (let f = 0; f < b.length / 8; f++) { const s = Math.floor(f / fps + 1e-6); for (let i = 0; i < 5; i++) b[f * 8 + i] = s >> (4 - i) & 1 ? 235 : 16; b[f * 8 + 5] = 16; b[f * 8 + 6] = 235; b[f * 8 + 7] = 16 }
  return b
}
const sound = Buffer.alloc(LONG * RATE * 2); for (let i = 0, a = 0; i < LONG * RATE; i++) { a += 2 * Math.PI * tone(Math.floor(i / RATE)) / RATE; sound.writeInt16LE(Math.round(9000 * Math.sin(a)), i * 2) }
writeFileSync(at('sound.raw'), sound)

const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-pix_fmt', 'yuv420p'], aac = ['-c:a', 'aac', '-b:a', '128k']
const hevc = ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=none:keyint=48', '-tag:v', 'hvc1']
/// Name, ending, picture, sound, and `{ fps, size, channels, filter }`.
const FILMS = [
  ['H264 AAC', 'mp4', h264, aac], ['H264 AAC', 'mkv', h264, aac], ['H264 AAC', 'mov', h264, aac], ['H264 AAC', 'ts', h264, aac], ['H264 MP3', 'avi', h264, ['-c:a', 'libmp3lame']],
  ['B-frames', 'mkv', ['-c:v', 'libx264', '-preset', 'veryfast', '-bf', '3', '-g', '96', '-pix_fmt', 'yuv420p'], ['-c:a', 'ac3']], ['Open groups', 'mkv', ['-c:v', 'libx264', '-preset', 'veryfast', '-bf', '3', '-g', '48', '-x264-params', 'open-gop=1', '-pix_fmt', 'yuv420p'], aac],
  ['Rare keyframes', 'mkv', ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '240', '-keyint_min', '240', '-sc_threshold', '0', '-pix_fmt', 'yuv420p'], aac],
  ['Ten bits', 'mkv', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le'], aac], ['All colours', 'mkv', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p'], aac],
  ['HEVC', 'mkv', [...hevc, '-pix_fmt', 'yuv420p'], ['-c:a', 'eac3']], ['HEVC 10', 'mp4', [...hevc, '-pix_fmt', 'yuv420p10le'], aac], ['AV1', 'mkv', ['-c:v', 'libsvtav1', '-preset', '12', '-g', '48'], ['-c:a', 'libopus']], ['VP9', 'webm', ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-g', '48'], ['-c:a', 'libopus']],
  ['MPEG2', 'mpg', ['-c:v', 'mpeg2video', '-b:v', '2M', '-g', '12'], ['-c:a', 'mp2'], { fps: 25 }], ['MPEG2', 'ts', ['-c:v', 'mpeg2video', '-b:v', '2M', '-g', '12'], ['-c:a', 'ac3'], { fps: 25 }], ['MPEG4', 'avi', ['-c:v', 'mpeg4', '-b:v', '1M', '-g', '100'], ['-c:a', 'libmp3lame']], ['MPEG4 B', 'avi', ['-c:v', 'mpeg4', '-b:v', '1M', '-bf', '2', '-g', '100', '-vtag', 'XVID'], ['-c:a', 'ac3']], ['WMV', 'wmv', ['-c:v', 'wmv2', '-b:v', '1M'], ['-c:a', 'wmav2']],
  ['Interlaced', 'mkv', [...h264, '-flags', '+ildct+ilme', '-x264opts', 'tff=1'], aac, { size: '720x576', fps: 25, filter: 'interlace' }], ['Interlaced MPEG2', 'ts', ['-c:v', 'mpeg2video', '-b:v', '4M', '-flags', '+ildct+ilme', '-g', '12'], ['-c:a', 'mp2'], { size: '720x576', fps: 25, filter: 'interlace' }],
  ['Fast', 'mkv', h264, aac, { fps: 60 }], ['Old rate', 'mkv', h264, aac, { fps: 24000 / 1001 }], ['Slow', 'mkv', h264, aac, { fps: 10 }], ['Uneven', 'mkv', h264, aac, { filter: "select='not(mod(n,3))+lt(n,200)'" }], ['Wide dots', 'mkv', h264, aac, { filter: 'setsar=64/45' }], ['Odd size', 'mkv', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p'], aac, { size: '321x181' }],
  ['DTS', 'mkv', h264, ['-c:a', 'dca', '-strict', '-2'], { channels: 6 }], ['TrueHD', 'mkv', h264, ['-c:a', 'truehd', '-strict', '-2'], { channels: 6 }], ['FLAC', 'mkv', h264, ['-c:a', 'flac']], ['FLAC 8', 'mkv', h264, ['-c:a', 'flac'], { channels: 8 }], ['Opus 6', 'mkv', h264, ['-c:a', 'libopus'], { channels: 6 }], ['Vorbis', 'mkv', h264, ['-c:a', 'libvorbis']], ['PCM', 'mov', h264, ['-c:a', 'pcm_s16le']], ['PCM 24', 'mkv', h264, ['-c:a', 'pcm_s24le']], ['ALAC', 'mp4', h264, ['-c:a', 'alac']], ['One speaker', 'mkv', h264, aac, { channels: 1 }], ['AAC 6', 'mkv', h264, ['-c:a', 'aac'], { channels: 6 }], ['AC3 6', 'mkv', h264, ['-c:a', 'ac3', '-b:a', '448k'], { channels: 6 }], ['CD rate', 'mkv', h264, ['-c:a', 'aac', '-ar', '44100']], ['Studio rate', 'mkv', h264, ['-c:a', 'flac', '-ar', '96000']], ['Low rate', 'mkv', h264, ['-c:a', 'aac', '-ar', '22050']],
  ['No sound', 'mkv', h264, null], ['Late sound', 'mkv', h264, aac, { late: 0.4 }], ['Starts late', 'ts', h264, aac, { start: 3600 }],
  // Subtitles: `subs` are the kinds in the file or `beside` it. The one named in `take`, or the first, is asked for.
  ...[['SRT', 'mkv', 'srt'], ['ASS', 'mkv', 'ass'], ['WebVTT', 'mkv', 'webvtt'], ['MovText', 'mp4', 'mov_text'], ['PGS', 'mkv', 'pgs'], ['VobSub', 'mkv', 'dvdsub'], ['DVB', 'mkv', 'dvbsub'], ['DVB', 'ts', 'dvbsub']].map(([n, e, kind]) => [`Words ${n}`, e, h264, aac, { subs: [kind, kind] }]),
  ['Words second', 'mkv', h264, aac, { subs: ['srt', 'srt'], take: 1 }], ['Words second PGS', 'mkv', h264, aac, { subs: ['pgs', 'pgs'], take: 1 }], ['Words mixed', 'mkv', h264, aac, { subs: ['srt', 'pgs', 'ass'], take: 1 }],
  ['Words SRT beside', 'mp4', h264, aac, { subs: ['srt'], beside: true }], ['Words ASS beside', 'mkv', h264, aac, { subs: ['ass'], beside: true }], ['Words VTT beside', 'avi', h264, ['-c:a', 'libmp3lame'], { subs: ['webvtt'], beside: true }], ['Words beside a recording', 'ts', h264, aac, { subs: ['srt'], beside: true, start: 3600 }],
  ['Words film starts late', 'mkv', h264, aac, { subs: ['srt', 'srt'], start: 5 }], ['Words PGS film starts late', 'mkv', h264, aac, { subs: ['pgs', 'pgs'], start: 5 }], ['Words DVB recording', 'ts', ['-c:v', 'mpeg2video', '-b:v', '2M', '-g', '12'], ['-c:a', 'mp2'], { subs: ['dvbsub', 'dvbsub'], start: 3600, fps: 25 }],
  ['Words HEVC 10', 'mkv', [...hevc, '-pix_fmt', 'yuv420p10le'], ['-c:a', 'eac3'], { subs: ['pgs', 'pgs'] }], ['Words HEVC 10 SRT', 'mkv', [...hevc, '-pix_fmt', 'yuv420p10le'], ['-c:a', 'eac3'], { subs: ['srt', 'srt'] }], ['Words AV1', 'mkv', ['-c:v', 'libsvtav1', '-preset', '12', '-g', '48', '-pix_fmt', 'yuv420p10le'], ['-c:a', 'libopus'], { subs: ['pgs', 'pgs'] }], ['Words AV1 SRT', 'mkv', ['-c:v', 'libsvtav1', '-preset', '12', '-g', '48', '-pix_fmt', 'yuv420p10le'], ['-c:a', 'libopus'], { subs: ['srt', 'srt'] }],
  ['Words HDR', 'mkv', ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=none:keyint=48:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', '-pix_fmt', 'yuv420p10le'], aac, { subs: ['pgs', 'pgs'] }],
  // As on a DVD: film and subtitles are kept in the same stretched dots.
  ['Words wide dots', 'mkv', h264, aac, { subs: ['dvdsub', 'dvdsub'], filter: 'setsar=64/45' }], ['Words wide MPEG2', 'mpg', ['-c:v', 'mpeg2video', '-b:v', '2M', '-g', '12'], ['-c:a', 'mp2'], { subs: ['srt'], beside: true, fps: 25, filter: 'setsar=64/45' }],
  ['Words on Blu-ray size', 'mkv', h264, aac, { subs: ['pgs', 'pgs'], canvas: [1920, 1080] }], ['Words uneven', 'mkv', h264, aac, { subs: ['pgs', 'pgs'], filter: "select='not(mod(n,3))+lt(n,200)'" }], ['Words rare keyframes', 'mkv', ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '240', '-keyint_min', '240', '-sc_threshold', '0', '-pix_fmt', 'yuv420p'], aac, { subs: ['pgs', 'pgs'] }], ['Words without sound', 'mkv', h264, null, { subs: ['pgs', 'pgs'] }]
].map(([kind, ending, video, audio, o = {}]) => ({ name: `${kind} in ${ending}`, ending, video, audio, fps: 24, size: '320x180', channels: 2, ...o }))

const PICTURE = new Set(['pgs', 'dvdsub', 'dvbsub'])
/// The words `shift` seconds off, as a file that ffmpeg reads. Each shows from 0.1 s to 0.9 s of its second.
function words(kind, shift, [w, h] = [320, 180]) {
  const said = s => (s + shift) % LONG, time = t => `00:00:${t.toFixed(3).padStart(6, '0')}`
  if (PICTURE.has(kind)) {
    const f = at(`${shift}-${w}.sup`), dvd = at(`${shift}-${w}-dvd.mkv`), dvb = at(`${shift}-${w}-dvb.mkv`), even = v => 2 * Math.round(v / 2)
    writeFileSync(f, sup(w, h, Array.from({ length: LONG }, (_, s) => [s + 0.1, s + 0.9, ...[said(s) * w / LONG + 2, h * 5 / 8, w / LONG - 4, h / 4].map(even)]))); if (kind === 'pgs') return f
    // ffmpeg counts from the first of them, which is at 0.1 s. It loses the ends, so a DVD's last until the next one,
    // and DVB's, which are a piece of their own, are put where they belong.
    ff('-itsoffset', '0.1', '-i', f, '-c:s', 'dvdsub', '-bsf:s', 'setts=duration=800000', dvd); if (kind === 'dvdsub') return dvd
    ff('-i', dvd, '-c:s', 'dvbsub', '-bsf:s', "setts=ts='(floor(N/2)+0.1+0.8*mod(N,2))/TB':duration='0.01/TB'", '-max_interleave_delta', '0', dvb); return dvb
  }
  const f = at(`${shift}.srt`); writeFileSync(f, Array.from({ length: LONG }, (_, s) => `${s + 1}\n${time(s + 0.1).replace('.', ',')} --> ${time(s + 0.9).replace('.', ',')}\nsecond ${said(s)}\n`).join('\n')); return f
}

function make(f) {
  const dir = at('films', f.name), out = join(dir, `${f.name}.${f.ending}`); mkdirSync(dir, { recursive: true })
  const twice = f.filter === 'interlace' ? 2 : 1, raw = at('clock.raw'); writeFileSync(raw, clock(f.fps * twice))
  ff('-f', 'rawvideo', '-pix_fmt', 'gray', '-s', '8x1', '-framerate', f.fps === 24000 / 1001 ? '24000/1001' : `${f.fps * twice}`, '-i', raw, ...(f.audio ? [...(f.late ? ['-itsoffset', `${f.late}`] : []), '-f', 's16le', '-ar', `${RATE}`, '-ac', '1', '-i', at('sound.raw')] : []),
    ...(f.subs && !f.beside ? f.subs.flatMap((k, i) => [...(k === 'pgs' ? ['-itsoffset', '0.1'] : []), '-i', words(k, i === (f.take ?? 0) ? 0 : 7, f.canvas)]) : []), ...(f.subs ? ['-map', '0:v', ...(f.audio ? ['-map', '1:a'] : []), ...(f.beside ? [] : f.subs.flatMap((k, i) => ['-map', `${(f.audio ? 2 : 1) + i}:s`, `-c:s:${i}`, PICTURE.has(k) ? 'copy' : k, `-metadata:s:s:${i}`, 'language=eng']))] : []),
    // Under the clock is room for the subtitles.
    '-vf', `scale=${f.subs ? '320:90' : f.size.replace('x', ':')}:flags=neighbor${f.subs ? ',pad=320:180:0:0' : ''}${f.filter ? `,${f.filter}` : ''}`, ...f.video, ...(f.audio ? [...f.audio, '-ac', `${f.channels}`] : []), ...(f.filter?.startsWith('select') ? ['-fps_mode', 'vfr'] : []), ...(f.start ? ['-output_ts_offset', `${f.start}`] : []), out)
  if (f.beside) { const e = { srt: 'srt', ass: 'ass', webvtt: 'vtt' }[f.subs[0]], to = join(dir, `${f.name}.en.${e}`); if (e === 'srt') writeFileSync(to, readFileSync(words('srt', 0))); else ff('-i', words('srt', 0), to) }
  return out
}

// --- The devices ---

const HLS = { Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2' }
const no = (...pairs) => pairs.map(([Property, Condition, Value]) => ({ Property, Condition, Value, IsRequired: false }))
const DEVICES = {
  // Takes nothing but a stream, so that everything is converted or repacked.
  stream: { MaxStreamingBitrate: 120000000, DirectPlayProfiles: [], TranscodingProfiles: [HLS], CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: no(['IsInterlaced', 'NotEquals', 'true'], ['IsAnamorphic', 'NotEquals', 'true'], ['VideoProfile', 'EqualsAny', 'high|main|baseline|constrained baseline']) }] },
  // A television with a receiver: more kinds of sound, on six speakers.
  television: { MaxStreamingBitrate: 120000000, DirectPlayProfiles: [], TranscodingProfiles: [{ ...HLS, VideoCodec: 'h264,hevc', AudioCodec: 'aac,ac3,eac3,mp3', MaxAudioChannels: '6' }] },
  // A browser that takes newer pictures, in the newer container.
  browser: { MaxStreamingBitrate: 120000000, DirectPlayProfiles: [], TranscodingProfiles: [{ ...HLS, Container: 'mp4', VideoCodec: 'av1,hevc,h264,vp9', AudioCodec: 'aac,opus,flac,ac3,eac3' }] },
  // A telephone far from home.
  telephone: { MaxStreamingBitrate: 700000, DirectPlayProfiles: [], TranscodingProfiles: [HLS] }
}

// How each takes subtitles. The browser shows those of a Blu-ray and ASS itself.
const LOADS = { stream: [{ Format: 'vtt', Method: 'External' }], television: [{ Format: 'srt', Method: 'External' }], telephone: [{ Format: 'vtt', Method: 'External' }], browser: [{ Format: 'vtt', Method: 'External' }, { Format: 'ass', Method: 'External' }, { Format: 'pgssub', Method: 'External' }] }
for (const d in DEVICES) DEVICES[d].SubtitleProfiles = LOADS[d]

// --- Playing ---

const lines = (text, base) => text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => { const u = new URL(l, base); return u.pathname + u.search })
/// The whole stream, from pieces asked for in a random order.
async function whole(api, address) {
  const get = async p => { const x = await api.get(p); if (x.status !== 200 || !x.buf.length) throw Error(`${p.split('?')[0].split('/').slice(-2).join('/')} answers ${x.status} with ${x.buf.length} bytes`); return x }
  const main = lines((await get(address)).text, api.url + address)[0], list = (await get(main)).text, pieces = lines(list, api.url + main), out = [], map = list.match(/#EXT-X-MAP:URI="([^"]+)"/)?.[1]
  const turns = pieces.map((_, i) => i)
  if (order === 'random') for (let i = turns.length - 1; i > 0; i--) { const j = random(i + 1); [turns[i], turns[j]] = [turns[j], turns[i]] }
  // Someone jumps ahead, watches to the end, and then the beginning.
  if (order === 'seek') { const n = 1 + random(pieces.length - 1); turns.push(...turns.splice(0, n)) }
  const start = map ? (u => u.pathname + u.search)(new URL(map, api.url + main)) : null; if (start) out.push((await get(start)).buf)
  const from = out.length; for (const i of turns) out[from + i] = (await get(pieces[i])).buf
  return { file: Buffer.concat(out), lengths: [...list.matchAll(/#EXTINF:([\d.]+)/g)].map(m => +m[1]), order: turns, pieces: out.slice(from), init: start ? out[0] : Buffer.alloc(0) }
}
/// What is seen in each 25th of a second and heard in each 50th, as the second of the film it is from. -1 is neither.
function look(file, words = false) {
  const p = probe(file), v = p.streams.find(s => s.codec_type === 'video'), a = p.streams.find(s => s.codec_type === 'audio'), from = +v.start_time
  const px = ff('-copyts', '-i', file, '-map', '0:v:0', '-vf', `setpts=PTS-${from}/TB${words ? ',crop=iw:ih/2:0:0' : ''},scale=in_range=auto:out_range=tv,format=gray,fps=25:start_time=0,scale=8:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-')
  const seen = []; for (let i = 0; i + 8 <= px.length; i += 8) { const [b, w] = [px[i + 5], px[i + 6]]; seen.push(w - b < 90 ? -1 : [0, 1, 2, 3, 4].reduce((n, k) => n * 2 + (px[i + k] > (b + w) / 2 ? 1 : 0), 0)) }
  const shown = words ? (b => { const o = []; for (let i = 0; i + LONG <= b.length; i += LONG) { const l = [...b.subarray(i, i + LONG)], top = Math.max(...l); o.push(top < 60 ? -1 : l.filter(x => x > top / 2).length > 1 ? -2 : l.indexOf(top)) } return o })(ff('-copyts', '-i', file, '-map', '0:v:0', '-vf', `setpts=PTS-${from}/TB,crop=iw:ih/4:0:ih*5/8,scale=in_range=auto:out_range=tv,format=gray,fps=25:start_time=0,scale=${LONG}:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-')) : []
  const heard = []
  if (a) {
    const pcm = ff('-copyts', '-i', file, '-map', '0:a:0', '-af', `asetpts=PTS-${from}/TB,aresample=8000:async=1:min_hard_comp=0.005:first_pts=0`, '-ac', '1', '-f', 's16le', '-'), n = 160
    for (let i = 0; i + n <= pcm.length / 2; i += n) {
      let best = -1, most = 0, all = 0; for (let k = 0; k < n; k++) all += pcm.readInt16LE((i + k) * 2) ** 2
      if (all / n > 200 ** 2) for (let s = 0; s < LONG; s++) { let x = 0, y = 0; const w = 2 * Math.PI * tone(s) / 8000; for (let k = 0; k < n; k++) { const q = pcm.readInt16LE((i + k) * 2); x += q * Math.cos(w * k); y += q * Math.sin(w * k) } const e = x * x + y * y; if (e > most) { most = e; best = s } }
      heard.push(best)
    }
  }
  return { v, a, seen, shown, heard, long: +p.format.duration }
}
/// When each second begins, by the middle of it: the first moment that shows `s`, if it is on for most of a second after.
const begins = (list, rate) => Array.from({ length: LONG }, (_, s) => { const all = list.flatMap((x, i) => x === s ? [i] : []); return all.length < rate / 2 ? null : all[Math.floor(all.length / 2)] / rate - 0.5 })

/// How much later the sound is than the picture, as the middle and the furthest of all seconds, in milliseconds.
function apart(w) {
  const v = begins(w.seen, 25), a = begins(w.heard, 50), d = v.flatMap((t, s) => t === null || a[s] === null ? [] : [Math.round((a[s] - t) * 1000)]).sort((x, y) => x - y)
  return d.length ? `sound ${d[Math.floor(d.length / 2)]} (${d[0]} to ${d.at(-1)}) ms` : ''
}
function judge(film, w, stream) {
  const bad = [], seen = begins(w.seen, 25), heard = begins(w.heard, 50), say = t => t === null ? 'never' : `${t.toFixed(2)} s`
  const wrong = (list, from, most) => list.flatMap((t, s) => t === null || Math.abs(t - s - from) > most ? [s] : [])
  // Slow films show each picture for longer.
  const v = wrong(seen, 0, Math.max(0.08, 1.5 / film.fps, film.filter?.startsWith('select') ? 0.15 : 0)); if (v.length) bad.push(`picture: second ${v[0]} shows at ${say(seen[v[0]])}${v.length > 1 ? `, and ${v.length - 1} more are wrong` : ''}`)
  if (!film.audio) { if (w.a) bad.push('has sound') } else if (!w.a) bad.push('no sound')
  else { const h = wrong(heard.slice(0, film.late ? -1 : undefined), film.late ?? 0, 0.08); if (h.length) bad.push(`sound: second ${h[0]} is heard at ${say(heard[h[0]])}, not ${say(h[0] + (film.late ?? 0))}${h.length > 1 ? `, and ${h.length - 1} more are wrong` : ''}`) }
  // A gap where pieces meet: silence within the film.
  const quiet = w.heard.slice(Math.ceil((film.late ?? 0) * 50) + 5, LONG * 50 - 10).filter(x => x < 0).length; // Where one ffmpeg's pieces meet another's, after a jump, up to 100 ms of sound are missing. In normal order nothing may be.
  const joins = stream.order ? stream.order.filter((n, i) => i && n !== stream.order[i - 1] + 1).length : 0
  if (film.audio && w.a && quiet > 1 + joins * 5) bad.push(`${quiet * 20} ms of silence in the middle`)
  const total = stream.lengths.reduce((a, b) => a + b, 0); if (Math.abs(total - LONG) > 0.5 + (film.late ?? 0)) bad.push(`the playlist lasts ${total.toFixed(2)} s`)
  return bad
}

/// Whether each second has its own words. `at` has when each was first and last on, or nothing.
function judgeWords(at, film) {
  // The end of a DVD's is not in our films, so they may last until the next.
  const end = film.subs[film.take ?? 0] === 'dvdsub' ? 0.2 : 0
  const wrong = at.flatMap((x, s) => !x || Math.abs(x[0] - s - 0.1) > 0.13 || x[1] - s - 0.9 > 0.13 + end || x[1] - s - 0.9 < -0.13 ? [s] : [])
  return wrong.length ? [`words: those of second ${wrong[0]} show ${at[wrong[0]] ? `from ${at[wrong[0]].map(t => t.toFixed(2)).join(' to ')} s` : 'never'}${wrong.length > 1 ? `, and ${wrong.length - 1} more are wrong` : ''}`] : []
}
/// Those drawn into the picture. Never may there be two, or one in the wrong place.
const drawn = shown => Array.from({ length: LONG }, (_, s) => { const on = shown.flatMap((x, i) => x === s ? [i / 25] : []); return on.length ? [on[0], on.at(-1) + 0.04] : null })
const stamp = t => t.trim().replace(',', '.').split(':').reduce((n, x) => n * 60 + +x, 0)
/// Those in a file the device loads.
function loaded(text, address) {
  const at = Array(LONG).fill(null)
  if (/\.ass\?/.test(address)) for (const m of text.matchAll(/^Dialogue: [^,]*,([^,]*),([^,]*),.*second (\d+)/gm)) at[+m[3]] = [stamp(m[1]), stamp(m[2])]
  else for (const m of text.matchAll(/([\d:.,]+) --> ([\d:.,]+)[^\n]*\r?\nsecond (\d+)/g)) at[+m[3]] = [stamp(m[1]), stamp(m[2])]
  return at
}

const devices = Object.keys(DEVICES).filter(d => !args.some(a => DEVICES[a]) || args.includes(d)), only = args.filter(a => !DEVICES[a]), films = FILMS.filter(f => !only.length || only.some(a => f.name.toLowerCase().includes(a.toLowerCase())))
/// The number of the track that is asked for. Those beside the film come first.
const chosen = (item, film) => item.MediaStreams.filter(t => t.Type === 'Subtitle')[film.take ?? 0]?.Index
const files = new Map(films.map(f => [f.name, make(f)]))
const server = await Server.fresh(); let count = 0, failed = 0
try {
  await finishSetup(server.url); const api = await new Api(server.url).as('play'); await addLibrary(api, 'Films', 'movies', at('films'))
  await scan(api, 'the films', async () => (await api.movies()).Items.length === films.length); await new Promise(d => setTimeout(d, 1000))
  const items = new Map((await api.movies('fields=MediaStreams')).Items.map(i => [i.Name, i]))
  for (const film of films) {
    // The film itself has to pass, or what is wrong is the film or this program.
    const own = judge(film, look(files.get(film.name), !!film.subs), { lengths: [LONG] }); if (own.length) { failed++; console.log(`✖ ${film.name}, untouched:\n    ${own.join('\n    ')}`); continue }
    const item = items.get(film.name); if (!item?.RunTimeTicks) { failed++; console.log(`✖ ${film.name}: ${item ? 'has no length' : 'is not listed'}`); continue }
    if (Math.abs(item.RunTimeTicks / 1e7 - LONG) > 0.6) { failed++; console.log(`✖ ${film.name}: lasts ${item.RunTimeTicks / 1e7} s`) }
    for (const device of devices) {
      count++; let say = [], how = ''
      try {
        const a = await api.as(`${device}-${count}`), got = (await a.post(`/Items/${item.Id}/PlaybackInfo?userId=${a.userId}`, { DeviceProfile: DEVICES[device], ...(film.subs ? { SubtitleStreamIndex: chosen(item, film) } : {}) })).json, source = got.MediaSources[0]
        if (!source.TranscodingUrl) say = ['no way to play it']
        else {
          const s = await whole(a, source.TranscodingUrl), f = at('out'); writeFileSync(f, s.file); const w = look(f, !!film.subs), was = probe(files.get(film.name)).streams
          how = `${w.v.codec_name}${w.v.codec_name === was.find(x => x.codec_type === 'video').codec_name ? '' : ' (converted)'} ${w.v.width}x${w.v.height}${w.v.field_order && w.v.field_order !== 'progressive' ? ` ${w.v.field_order}` : ''}${w.v.sample_aspect_ratio && w.v.sample_aspect_ratio !== '1:1' ? ` dots ${w.v.sample_aspect_ratio}` : ''}, ${w.a ? `${w.a.codec_name} ${w.a.channels}, ${apart(w)}` : 'no sound'}`
          say = judge(film, w, s)
          if (film.subs) {
            const t = source.MediaStreams.find(t => t.Index === chosen(item, film)); how += `, words ${t.DeliveryMethod}${t.DeliveryUrl ? ` ${t.DeliveryUrl.match(/\.(\w+)\?/)[1]}` : ''}`
            if (t.DeliveryMethod === 'Encode') { say.push(...judgeWords(drawn(w.shown), film)); if (w.shown.includes(-2)) say.push('words: two at once') }
            else {
              if (w.shown.some(x => x !== -1)) say.push('words: some are in the picture too')
              const r = await a.get(t.DeliveryUrl); if (r.status !== 200) say.push(`words: ${r.status}`)
              // The device draws these itself, so ffmpeg does it here, on a black picture.
              else if (t.DeliveryUrl.includes('.pgssub')) { writeFileSync(at('got.sup'), r.buf); ff('-f', 'lavfi', '-i', `color=black:s=${(film.canvas ?? [320, 180]).join('x')}:r=25:d=${LONG}`, '-i', at('got.sup'), '-filter_complex', '[0:v][1:s]overlay', '-t', `${LONG}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'matroska', at('got.mkv')); say.push(...judgeWords(drawn(look(at('got.mkv'), true).shown), film)) }
              else say.push(...judgeWords(loaded(r.text, t.DeliveryUrl), film))
            }
          }
          if (keep) { const d = join(keep, `${film.name}, ${device}`); mkdirSync(d, { recursive: true }); s.pieces.forEach((b, i) => writeFileSync(join(d, `${String(i).padStart(2, '0')}.bin`), Buffer.concat([s.init, b]))); writeFileSync(join(d, 'order'), s.order.join(' ')) }
          await a.call('DELETE', `/Videos/ActiveEncodings?deviceId=${device}-${count}&playSessionId=${got.PlaySessionId}`)
        }
      } catch (e) { say = [e.message.split('\n')[0].slice(0, 300)] }
      if (say.length) failed++
      console.log(`${say.length ? '✖' : '✔'} ${film.name}, ${device}: ${how}${say.length ? `\n    ${say.join('\n    ')}` : ''}`)
      if (!server.running) throw Error(`the server ended:\n${server.log}`)
    }
  }
} finally { await server.close() }
console.log(`${count} played, ${failed} wrong, seed ${seed}`); if (failed) process.exitCode = 1
