// Reads films, pictures and subtitles as strangers make them, and damaged ones, with the server's own readers
// (server/look.blood).
//   e2e/run.sh files [--for SECONDS] [--seed N] [FILE ...]
// First, odd but whole films: what we read has to be what ffprobe says, or be left to ffprobe. mkvmerge and MP4Box
// make some too, if they are installed. Pictures made smaller have to look as ffmpeg makes them, and subtitles keep
// their lines. Then damaged copies of them all, for as long as was asked: none may end the
// reader or keep it busy, and AddressSanitizer watches it where it is installed. The ones that do are kept, and
// named. With FILEs, only those are compared.
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const top = join(dirname(fileURLToPath(import.meta.url)), '../..'), args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1] }
const seconds = +flag('--for', 60), seed = +flag('--seed', Date.now() % 1e6), only = args.map(f => resolve(process.env.FROM ?? '.', f))
if (!Number.isFinite(seconds) || !Number.isFinite(seed)) throw Error('--for and --seed need a number')
let r = seed >>> 0; const random = n => { r = (r + 0x6D2B79F5) >>> 0; let t = r; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) % n }, pick = a => a[random(a.length)]
const home = mkdtempSync(join(tmpdir(), 'files-')), kept = join(tmpdir(), 'peebee-bad-files'), at = n => join(home, n)
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
const look = process.env.LOOK ?? at('look')
if (!process.env.LOOK) {
  const build = (...how) => spawnSync('blood', ['build', 'peebee.look.main', '--dev', ...how, '-o', look], { cwd: top, encoding: 'utf8' })
  // Clang's part of it is a package of its own on Ubuntu: libclang-rt-18-dev.
  if (build('--asan').status) { const plain = build(); if (plain.status) throw Error(plain.stderr); console.log('built without AddressSanitizer: is libclang-rt-dev installed?') }
}
let bad = 0; const complain = text => { bad++; console.log(text) }

/// What `look` says of each file, and the file it stopped at if it did. A trap ends it, so the last name it wrote is to blame.
function ask(files, how) {
  const p = spawnSync(look, [...(how ? [how] : []), ...files], { encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 28 }), lines = p.stdout.split('\n'), said = new Map()
  let last
  for (const l of lines) if (l.startsWith('/')) last = l; else if (l) { try { said.set(last, JSON.parse(l)) } catch { /* cut off by the end */ } }
  return { said, stopped: p.status === 0 ? undefined : last ?? files[0], why: p.error?.code === 'ETIMEDOUT' ? 'took too long' : `ended with ${p.signal ?? p.status}: ${p.stderr.trim().split('\n')[0].slice(0, 300)}` }
}

// --- Odd films ---

const films = []
function make(name, tool, ...a) {
  const p = spawnSync(tool, a, { cwd: home, encoding: 'utf8' })
  // mkvmerge says 1 for a warning.
  if (p.error || p.status > (tool === 'mkvmerge' ? 1 : 0)) throw Error(`${tool} could not make ${name}: ${p.error?.message ?? p.stderr}`)
  films.push(name)
}
const ff = (name, ...a) => make(name, 'ffmpeg', '-nostdin', '-v', 'error', '-y', ...a, name)
const has = tool => !spawnSync(tool, ['--version'], { stdio: 'ignore' }).error
function odd() {
  const picture = (size, rate, long) => ['-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}:d=${long}`], x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-pix_fmt', 'yuv420p'], V = picture('320x180', 24, 12), copy = ['-c', 'copy']
  const both = (name, ...a) => { ff(`${name}.mp4`, ...a); ff(`${name}.mkv`, '-i', `${name}.mp4`, ...copy) }
  both('plain', ...V, '-f', 'lavfi', '-i', 'sine=440:r=48000:d=12', ...x264, '-c:a', 'aac'); const P = ['-i', 'plain.mp4']
  // Where the header is, and films in pieces.
  ff('fast.mp4', ...P, ...copy, '-movflags', 'faststart'); ff('fragments.mp4', ...P, ...copy, '-movflags', 'frag_keyframe+empty_moov'); ff('live.mkv', ...P, ...copy, '-live', '1'); ff('cues-first.mkv', ...P, ...copy, '-cues_to_front', '1'); ff('quicktime.mov', ...P, ...copy)
  // Cut or moved without encoding again, with fine clocks and coarse ones.
  for (const clock of [600, 1000, 90000]) for (const from of [0.5, 3, 7.5]) ff(`cut-${clock}-${from}.mp4`, '-ss', `${from}`, ...P, ...copy, '-video_track_timescale', `${clock}`)
  ff('cut-end.mp4', ...P, '-t', '5', ...copy); ff('late.mp4', '-itsoffset', '2', ...P, ...copy); ff('late-sound.mp4', ...P, '-itsoffset', '0.7', ...P, '-map', '0:v', '-map', '1:a', ...copy); ff('late-picture.mp4', '-itsoffset', '0.7', ...P, ...P, '-map', '0:v', '-map', '1:a', ...copy)
  ff('turned.mp4', '-display_rotation', '90', ...P, ...copy)
  // Pictures.
  both('b-frames', ...V, ...x264, '-bf', '3'); both('uneven', ...V, ...x264, '-vf', "select='not(mod(n,3))+lt(n,100)'", '-fps_mode', 'vfr'); both('wide-pixels', ...V, ...x264, '-vf', 'setsar=4/3')
  both('interlaced', ...picture('720x480', '30000/1001', 6), ...x264, '-flags', '+ildct+ilme', '-x264opts', 'tff=1'); both('one-a-second', ...picture('320x180', 1, 30), ...x264); both('120-a-second', ...picture('320x180', 120, 4), ...x264); both('15-a-second', ...picture('320x180', '15000/1001', 6), ...x264)
  ff('tape.dv', ...picture('720x576', 25, 3), '-f', 'lavfi', '-i', 'sine=440:r=48000:d=3', '-target', 'pal-dv')
  ff('422.mp4', ...V, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv422p'); ff('ten-bits.mkv', ...V, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le')
  const hevc = (name, transfer) => both(name, ...V, '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1', ...(transfer ? ['-color_primaries', 'bt2020', '-color_trc', transfer, '-colorspace', 'bt2020nc'] : []), '-x265-params', `log-level=none${transfer ? `:colorprim=bt2020:transfer=${transfer}:colormatrix=bt2020nc` : ''}`)
  hevc('hevc'); hevc('hdr10', 'smpte2084'); hevc('hlg', 'arib-std-b67')
  // Sound.
  for (const c of ['ac3', 'eac3', 'flac', 'libopus', 'libvorbis', 'libmp3lame']) for (const e of ['mkv', 'mp4']) ff(`${c}.${e}`, ...P, '-c:v', 'copy', '-strict', '-2', '-c:a', c)
  for (const [n, ...a] of [['ac3-448', '-b:a', '448k', '-ac', '6'], ['ac3-44100', '-b:a', '640k', '-ar', '44100']]) ff(`${n}.mkv`, ...P, '-c:v', 'copy', '-c:a', 'ac3', ...a)
  ff('ac3-twice.mkv', ...P, '-map', '0:v', '-map', '0:a', '-map', '0:a', '-c:v', 'copy', '-c:a', 'ac3', '-b:a:0', '192k', '-b:a:1', '384k')
  both('six-channels', ...P, '-c:v', 'copy', '-c:a', 'aac', '-ac', '6', '-ar', '44100'); ff('low-rate.mp4', ...P, '-c:v', 'copy', '-c:a', 'aac', '-ar', '22050')
  // Words, covers, names, chapters, and tracks in another order.
  writeFileSync(at('late.srt'), '1\n00:00:01,000 --> 00:00:03,000\nHi\n\n2\n00:00:30,000 --> 00:00:32,000\nToo late\n'); writeFileSync(at('chapters.txt'), ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=6000\ntitle=One\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=6000\nEND=12000\ntitle=Two\n')
  const words = [...P, '-i', 'late.srt', '-map', '0', '-map', '1', ...copy, '-metadata:s:s:0', 'language=fre']
  ff('words.mkv', ...words, '-metadata:s:s:0', 'title=Été', '-disposition:s:0', 'forced+hearing_impaired'); ff('words.mp4', ...words, '-c:s', 'mov_text')
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=100x100', '-frames:v', '1', at('cover.jpg')])
  ff('cover.mp4', ...P, '-i', 'cover.jpg', '-map', '0', '-map', '1', ...copy, '-disposition:v:1', 'attached_pic'); ff('cover.mkv', ...P, '-attach', 'cover.jpg', '-metadata:s:t', 'mimetype=image/jpeg', ...copy)
  ff('named.mp4', ...P, ...copy, '-metadata:s:a:0', 'title=Name'); for (const e of ['mp4', 'mkv']) { ff(`chapters.${e}`, ...P, '-i', 'chapters.txt', '-map_metadata', '1', ...copy); ff(`sound-first.${e}`, ...P, '-map', '0:a', '-map', '0:v', '-map', '0:a', ...copy); ff(`two-pictures.${e}`, ...P, ...P, '-map', '0', '-map', '1:v', ...copy) }
  // It packs several pieces of sound into one block, which ffmpeg never does.
  if (has('mkvmerge')) for (const lace of ['', '--disable-lacing']) make(`mkvmerge-ac3${lace}.mkv`, 'mkvmerge', '-q', '-o', `mkvmerge-ac3${lace}.mkv`, ...(lace ? [lace] : []), 'ac3-twice.mkv')
  if (has('mkvmerge')) for (const [n, ...a] of [['plain'], ['languages', '--language', '0:ja', '--language', '1:pt-BR'], ['late', '--sync', '1:700'], ['cut', '--split', 'parts:3s-6s'], ['packed', '--compression', '-1:zlib'], ['cropped', '--cropping', '0:0,10,0,10'], ['stretched', '--display-dimensions', '0:640x480'], ['other-rate', '--default-duration', '0:25p'], ['off', '--track-enabled-flag', '1:0'], ['3d', '--stereo-mode', '0:side_by_side_left_first']]) make(`mkvmerge-${n}.mkv`, 'mkvmerge', '-q', '-o', `mkvmerge-${n}.mkv`, ...a, 'plain.mp4')
  if (has('MP4Box')) for (const [n, ...a] of [['plain', '-add', 'plain.mp4', '-new'], ['late', '-add', 'plain.mp4:delay=700', '-new'], ['mixed', '-inter', '500', 'plain.mp4', '-out'], ['fragments', '-frag', '1000', 'plain.mp4', '-out'], ['cut', '-splitx', '3:7', 'plain.mp4', '-out']]) make(`mp4box-${n}.mp4`, 'MP4Box', '-quiet', ...a, `mp4box-${n}.mp4`)
  // The end is missing, and one film after another.
  for (const [n, f] of [['ends-early.mkv', 'plain.mkv'], ['ends-early.mp4', 'fast.mp4']]) { writeFileSync(at(n), readFileSync(at(f)).subarray(0, 200000)); films.push(n) }
  for (const e of ['mkv', 'mp4']) { const b = readFileSync(at(`plain.${e}`)); writeFileSync(at(`twice.${e}`), Buffer.concat([b, b])); films.push(`twice.${e}`) }
  // Many empty parts before the film. Reading each on its own takes seconds here, and minutes in a larger file.
  const many = (part, n) => Buffer.alloc(part.length * n, part), mp4 = readFileSync(at('fast.mp4')), first = mp4.readUInt32BE(0); writeFileSync(at('flood.mp4'), Buffer.concat([mp4.subarray(0, first), many(Buffer.from('\0\0\0\x08free', 'latin1'), 8e6), mp4.subarray(first)])); films.push('flood.mp4')
}

/// Where what we read differs from what ffprobe says, in words.
function differences(ours, theirs) {
  if (!theirs) return ['ffprobe can’t read it, and we say that we can']
  const out = [], far = (a, b, most) => Math.abs(a - b) > most
  if (far(ours.ticks, theirs.ticks, 500000)) out.push(`it lasts ${ours.ticks / 1e7} s, not ${theirs.ticks / 1e7}`)
  if (ours.container !== theirs.container) out.push(`a ${ours.container}, not a ${theirs.container}`)
  if (ours.tracks.length !== theirs.tracks.length) return [...out, `${ours.tracks.length} tracks, not ${theirs.tracks.length}`]
  ours.tracks.forEach((a, i) => {
    const b = theirs.tracks[i]
    for (const k in b) {
      if (k === 'bitrate' ? a[k] > 0 && far(a[k], b[k], Math.max(2000, b[k] / 50)) || !a[k] && b[k] : k === 'fps' ? far(a[k], b[k], 0.01) : k === 'bits' && a.kind !== 'Video' ? false : a[k] !== b[k]) out.push(`track ${a.index}: ${k} ${JSON.stringify(a[k])}, not ${JSON.stringify(b[k])}`)
    }
  })
  return out
}
function compare(files) {
  let same = 0, left = 0
  for (const f of files) {
    // Alone first, because ffprobe takes its own time.
    const start = Date.now(); ask([f]); const took = Date.now() - start; if (took > 1500) complain(`${basename(f)}: took us ${took} ms to read`)
    const { said, stopped, why } = ask([f], '--probe'), s = said.get(f)
    if (stopped) complain(`${basename(f)}: the reader ${why}`)
    else if (!s.ours) left++
    else { const d = differences(s.ours, s.theirs); if (d.length) complain(`${basename(f)}: ${d.join('; ')}`); else same++ }
  }
  console.log(`${files.length} whole films: ${same} read as ffprobe does, ${left} left to ffprobe`)
}

// --- Pictures and subtitles ---

const others = { '--pictures': [], '--subtitles': [] }
function oddPictures() {
  const list = others['--pictures'], add = (name, ...a) => { ff(name, ...a); films.pop(); list.push(name) }, smooth = (w, h) => ['-f', 'lavfi', '-i', `gradients=s=${w}x${h}:c0=red:c1=yellow:c2=blue:n=3:x0=0:y0=0:x1=${w}:y1=${h}:seed=1:d=0.04`, '-frames:v', '1']
  for (const [n, f] of [['420', 'yuvj420p'], ['422', 'yuvj422p'], ['444', 'yuvj444p'], ['grey', 'gray']]) add(`${n}.jpg`, ...smooth(600, 900), '-pix_fmt', f, '-q:v', '2')
  add('odd-size.jpg', ...smooth(601, 899), '-q:v', '2'); add('wide.jpg', ...smooth(3000, 200), '-q:v', '2'); add('large.jpg', ...smooth(4000, 6000), '-q:v', '2')
  for (const f of ['rgb24', 'rgba', 'gray', 'ya8', 'pal8', 'monob', 'rgb48be', 'rgba64be', 'gray16be']) add(`${f}.png`, ...smooth(600, 900), '-pix_fmt', f)
  add('lossy.webp', ...smooth(600, 900), '-c:v', 'libwebp', '-quality', '95'); add('lossless.webp', ...smooth(600, 900), '-c:v', 'libwebp', '-lossless', '1')
}
/// The colours of a picture in 4 by 6 parts. In two steps, because ffmpeg smears a JPEG's colours in one.
const colours = f => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', f, '-vf', 'scale=40:60:flags=area,format=rgb24,scale=4:6:flags=area', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])
function comparePictures() {
  let same = 0
  for (const n of others['--pictures']) {
    const f = at(n), { said, stopped, why } = ask([f], '--pictures'), ext = said.get(f)
    if (stopped) { complain(`${n}: the reader ${why}`); continue }
    // Formats that the server leaves alone are sent as they are.
    if (ext === null) { console.log(`${n}: left as it is`); continue }
    const a = colours(f), b = colours(`${f}.small.${ext}`), worst = Math.max(...a.map((v, i) => Math.abs(v - b[i])))
    if (worst > 14) complain(`${n}: a colour is off by ${worst} of 255 when it is made smaller`); else same++
  }
  console.log(`${others['--pictures'].length} pictures: ${same} right when made smaller`)
}
function oddSubtitles() {
  const add = (name, text) => { writeFileSync(at(name), text); others['--subtitles'].push(name) }, two = 'WEBVTT\n\n00:01.000 --> 00:02.000\nHello &amp; <i>you</i>\n\n01:00:05.000 --> 01:00:07.250 align:start\nçedilla 東京\n"two"\n'
  add('plain.vtt', two); add('returns.vtt', two.replaceAll('\n', '\r\n')); add('wide-letters.vtt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(two, 'utf16le')])); add('old-letters.vtt', Buffer.from(two.replace('東京', 'é'), 'latin1'))
  // As much as one file may hold, in captions as long as ffmpeg lets through. It takes 1.2 s, and AddressSanitizer
  // makes that 4 s. Copying the caption for each line took 14 s without it.
  add('long-captions.vtt', `WEBVTT\n\n${Array.from({ length: 60 }, (_, i) => `00:${String(i).padStart(2, '0')}.000 --> 00:${String(i).padStart(2, '0')}.900\n${'ab\n'.repeat(50000)}\n`).join('')}`)
  for (const n of others['--subtitles']) {
    const start = Date.now(), { said, stopped, why } = ask([at(n)], '--subtitles'), took = Date.now() - start, [size, whole] = said.get(at(n)) ?? []
    if (stopped) complain(`${n}: the reader ${why}`); else if (!whole || size < 50) complain(`${n}: the lines are lost, or the list isn't JSON`); else if (took > 8000) complain(`${n}: took us ${took} ms to read`)
  }
  console.log(`${others['--subtitles'].length} subtitles`)
}

// --- Damaged files ---

const NUMBERS = [0n, 1n, 7n, 8n, 15n, 16n, 0x7fn, 0x80n, 0xffn, 0x7fffffffn, 0x80000000n, 0xffffffffn, 1n << 32n, 1n << 62n, (1n << 63n) - 1n, (1n << 64n) - 1n]
/// The parts of a file that our readers look at, so that the damage isn't all in the pictures.
function heads(b, name) {
  if (/\.(jpg|png|webp)$/.test(name)) return [[0, 1200], [0, b.length]]
  if (/\.vtt$/.test(name)) return [[0, b.length]]
  if (/\.(mkv|webm)$/.test(name)) return [[0, 6000], [Math.max(0, b.length - 3000), b.length]]
  const m = b.indexOf('moov'); return m < 0 ? [[0, b.length]] : [[Math.max(0, m - 8), m + 12000]]
}
function damage(whole, places) {
  let b = Buffer.from(whole); const [from, to] = pick(places)
  for (let n = pick([1, 1, 1, 2, 4, 12]); n > 0; n--) {
    const end = Math.min(to, b.length); if (end <= from) break
    const p = from + random(end - from), how = random(100)
    if (how < 35) b[p] = pick([0, 1, 0x7f, 0x80, 0xff, random(256)])
    else if (how < 80) { const wide = pick([1, 2, 4, 4, 8]), v = Buffer.alloc(8); v.writeBigUInt64BE(pick(NUMBERS)); v.copy(b, p, 8 - wide) }
    else if (how < 88) b = Buffer.concat([b.subarray(0, p), b.subarray(p + 1 + random(40))])
    else if (how < 95) b = Buffer.concat([b.subarray(0, p), Buffer.from(Array.from({ length: 1 + random(20) }, () => random(256))), b.subarray(p)])
    else { b = b.subarray(0, p); break }
  }
  return b
}
function hurt() {
  const read = names => names.filter(n => statSync(at(n)).size < 4e6).map(n => { const b = readFileSync(at(n)); return { n, b, places: heads(b, n) } }), end = Date.now() + seconds * 1000
  // Films get as many turns as the rest together. Pictures take longer each, so they come in smaller lots.
  const kinds = [['', read(films), 200], ['--pictures', read(others['--pictures']), 40], ['', read(films), 200], ['--subtitles', read(others['--subtitles']), 200]]
  // Each kind of end is said once: the same mistake turns up again and again.
  const known = new Set()
  let turn = 0; const tried = {}; mkdirSync(at('damaged'))
  while (Date.now() < end && known.size < 10) {
    const [how, whole, many] = kinds[turn++ % kinds.length]
    let batch = Array.from({ length: many }, (_, i) => { const w = pick(whole), f = at(`damaged/${i}${extname(w.n)}`); writeFileSync(f, damage(w.b, w.places)); return f })
    const kind = how.slice(2) || 'films'; tried[kind] = (tried[kind] ?? 0) + batch.length
    while (batch.length) {
      const { stopped, why } = ask(batch, how); if (!stopped) break
      batch = batch.slice(batch.indexOf(stopped) + 1); if (known.has(why)) continue; known.add(why)
      mkdirSync(kept, { recursive: true }); const keep = join(kept, `${seed}-${bad}${extname(stopped)}`); copyFileSync(stopped, keep); complain(`${keep}: the reader ${why}`)
    }
  }
  console.log(`damaged: ${Object.entries(tried).map(([k, n]) => `${n} ${k}`).join(', ')}, seed ${seed}`)
}

if (only.length) compare(only); else { odd(); compare(films.map(at)); oddPictures(); comparePictures(); oddSubtitles(); hurt() }
if (bad) { console.log(`${bad} to look at`); process.exitCode = 1 }
