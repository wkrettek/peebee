// APP-60, APP-1691, APP-3495, APP-34944. Play through END, seek to every frame, then try 200 random jumps against
// FFmpeg's own presentation times and hashes. No downloaded films.
// e2e/run.sh zoo [--seed N] [--keep] [film ...]    e.g. e2e/run.sh zoo --keep hevc.mkv
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = join(import.meta.dirname, '../..'), helper = resolve(root, process.env.PEEBEE_DECODER ?? process.env.PEEBEE_FILM ?? 'build/peebee-client')
if (!existsSync(helper)) throw Error(`missing helper ${helper}; run clients/build.sh native first`)
const h = 'libx264', hevc = 'libx265 -preset ultrafast -x265-params pools=none:frame-threads=1:log-level=error'
const hevcLayers = 'libx265 -pix_fmt yuv420p10le -x265-params pools=none:frame-threads=1:log-level=error:temporal-layers=2:keyint=25:b-adapt=0:bframes=4:open-gop=0'
const av1 = 'libaom-av1 -cpu-used 8', vp9 = 'libvpx-vp9 -deadline realtime'
const films = {
  'plain.mp4': h, 'plain.mkv': h, 'plain.mov': h, 'plain.ts': h, 'plain.m2ts': h, 'plain.flv': h,
  'screen.mkv': h + ' -pix_fmt yuv444p -color_range pc', 'studio.mp4': h + ' -pix_fmt yuv422p',
  'open.mp4': h + ' -bf 3 -x264-params open-gop=1:b-adapt=0:scenecut=0',
  'ten.mkv': h + ' -pix_fmt yuv420p10le', 'ten.mp4': h + ' -pix_fmt yuv420p10le',
  'full.mp4': h + ' -color_range pc', 'full.mkv': hevc + ' -color_range pc',
  'hevc.mp4': hevc, 'hevc.mkv': hevc, 'hevc.ts': hevc,
  'hevc-422.mkv': hevc + ' -pix_fmt yuv422p', 'hevc-444.mkv': hevc + ' -pix_fmt yuv444p',
  'hevc10.mkv': hevc + ' -pix_fmt yuv420p10le', 'hevc10.mp4': hevc + ' -pix_fmt yuv420p10le',
  'hevc-layers.mkv': hevcLayers, 'hevc-layers.ts': hevcLayers,
  'hevc12.mkv': hevc + ' -pix_fmt yuv420p12le',
  'av1.mp4': av1, 'av1-10.mkv': av1 + ' -pix_fmt yuv420p10le', 'av1.mkv': av1, 'av1.webm': av1,
  'vp8.webm': 'libvpx', 'vp9.webm': vp9, 'vp9.mkv': vp9, 'vp9.mp4': vp9,
  'mpeg2.ts': 'mpeg2video', 'mpeg2.mkv': 'mpeg2video', 'mpeg2.m2ts': 'mpeg2video',
  'xvid.avi': 'mpeg4 -vtag XVID', 'divx.avi': 'mpeg4 -vtag DIVX', 'mpeg4.mp4': 'mpeg4',
  'xvid-b.avi': 'mpeg4 -vtag XVID -bf 2',
  'h264-b.avi': h + ' -bf 2 -x264-params scenecut=0:b-adapt=0',
  'old.wmv': 'wmv2', 'camera.avi': 'mjpeg', 'camera.mov': 'mjpeg', 'theora.ogv': 'libtheora',
  'uneven.mkv': h + ' -vf setpts=PTS+floor(N/5)*3 -fps_mode passthrough',
  'wide.mp4': h + ' -vf setsar=4/3', 'turned.mov': h, 'late.ts': h + ' -output_ts_offset 7',
  // Cross the 33-bit MPEG-TS clock wrap within the first five pictures.
  'wrap.ts': h + ' -mpegts_copyts 1 -output_ts_offset 95443.56',
  'late-video.mp4': h,
  'fields.ts': 'mpeg2video -flags +ilme+ildct -top 1', 'bottom.ts': 'mpeg2video -flags +ilme+ildct -top 0',
  'odd.avi': 'mpeg4 -vf crop=95:63:0:0:exact=1', 'odd.webm': vp9 + ' -vf crop=95:63:0:0:exact=1',
  'crop.mp4': h + ' -bsf:v h264_metadata=crop_right=4:crop_bottom=2',
  'tracks.mkv': h, 'cover.mp4': h, 'unindexed.avi': 'mpeg4',
}
const smoke = ['plain.mp4', 'hevc10.mkv', 'av1.webm', 'studio.mp4', 'screen.mkv']
const required = new Set(['hevc-layers.mkv', 'hevc-layers.ts', ...smoke, 'open.mp4', 'wrap.ts', 'late-video.mp4', 'full.mp4', 'full.mkv',
  'xvid-b.avi', 'turned.mov', 'fields.ts', 'bottom.ts', 'hevc-422.mkv', 'hevc-444.mkv'])
const sound = {
  'mono.mov': ['pcm_s16le', 1], 'stereo.mov': ['pcm_f32le', 2], 'six.mov': ['pcm_s24le', 6],
  'eight.mov': ['pcm_s24le', 8], 'eight.mp4': ['alac', 8], 'eight.mkv': ['flac', 8],
}
const source = join(root, 'clients/film/try/hear.c')
const all = Object.keys(films)
required.add('h264-b.avi')
// A checkout before #418 has neither sound output nor its test driver.
if (existsSync(source) || JSON.parse(execFileSync(helper, ['--kinds'])).audio?.length) {
  smoke.push('stereo.mov')
  all.push(...Object.keys(sound))
}
const { values, positionals: names } = parseArgs({ allowPositionals: true, options: {
  quick: { type: 'boolean' }, keep: { type: 'boolean' }, seed: { type: 'string', default: '349' },
} })
if (!Number.isSafeInteger(+values.seed)) throw Error('expected a seed number')
const dir = mkdtempSync(join(tmpdir(), 'zoo-')), driver = join(dir, 'read')
const ff = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-threads', '1', ...args], { timeout: 15000 })
function jumps(limit) {
  let seed = +values.seed
  return Array.from({ length: values.quick ? 8 : 200 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor(seed / 2 ** 32 * limit)
  })
}

// Different noise in every channel exposes a one-sample slip or a swapped
// pair. Decode the reference once, without seeks.
function listen(name) {
  const [codec, channels] = sound[name], file = join(dir, name), raw = join(dir, 'noise')
  const hear = join(dir, 'hear'), out = join(dir, 'heard')
  if (!existsSync(hear)) execFileSync(process.env.CC ?? 'cc', ['-std=c17', '-O2', source, '-o', hear])
  // Take successive samples of one long noise track as interleaved channels.
  writeFileSync(raw, ff('-f', 'lavfi', '-i', 'anoisesrc=r=48000:s=349:d=' + channels, '-f', 's16le', '-'))
  ff('-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=25:d=1', '-f', 's16le', '-ar', '48000', '-ac', String(channels),
    '-i', raw, '-c:v', h, '-threads:v', '1', '-g', '8', '-c:a', codec, file)
  const ref = ff('-i', file, '-map', '0:a:0', '-af', 'aresample=48000:rematrix_maxval=1:ochl=stereo:osf=flt', '-f', 'f32le', '-')
  if (ref.length !== 48000 * 8) throw Error('expected one second of stereo')
  const goals = [0, ...jumps(1000000)]
  const log = execFileSync(hear, [helper, file, out, '2', ...goals.map(String)], { timeout: 45000, encoding: 'utf8' })
  const replies = log.split('\n').filter(l => l.startsWith('sound '))
  if (!log.endsWith('exit 0\n') || log.includes('trouble') || replies.length !== goals.length) throw Error('incomplete sound run')
  for (const [i, goal] of goals.entries()) {
    const [, picture, start, frames, holes, end] = replies[i].split(' ').map(Number)
    const want = Math.floor(goal / 40000) * 40000
    // Rounding a packet time to microseconds can put the first sample
    // just before the picture. The helper then starts one sample later.
    const first = Math.round(start * 48 / 1000)
    const expected = ref.subarray(first * 8), got = readFileSync(out + '.' + i)
    if (picture !== want || !(start >= want && start <= want + 21) || holes !== 0 || end !== 1 ||
        frames * 8 !== expected.length || got.length !== expected.length)
      throw Error('goal ' + goal + ' us, ' + replies[i])
    for (let j = 0; j < got.length; j += 4)
      if (!(Math.abs(got.readFloatLE(j) - expected.readFloatLE(j)) <= 1e-6))
        throw Error('goal ' + goal + ' us, wrong sample ' + (j / 4))
  }
  return 'works'
}

function make(name, file) {
  if (!Object.hasOwn(films, name)) throw Error('unknown film')
  const src = ['-f', 'lavfi', '-i', 'testsrc2=s=96x64:r=25:d=0.8']
  const opts = ['-threads:v', '1', '-g', '8', '-c:v', ...films[name].split(' ')]
  if (name === 'late-video.mp4') {
    src.unshift('-itsoffset', '0.24')
    src.push('-f', 'lavfi', '-i', 'sine=d=1.04', '-map', '0:v', '-map', '1:a')
    opts.push('-c:a', 'aac', '-fps_mode', 'passthrough')
  }
  if (name === 'tracks.mkv') {
    src.push('-f', 'lavfi', '-i', 'color=blue:s=64x48:d=0.8', '-f', 'lavfi', '-i', 'sine=d=0.8',
      '-map', '0:v', '-map', '1:v', '-map', '2:a', '-map', '2:a', '-c:a', 'aac', '-disposition:v:0', 'default')
  }
  if (name === 'cover.mp4') {
    src.push('-f', 'lavfi', '-i', 'color=red:s=64x64:d=0.04', '-map', '0:v', '-map', '1:v')
    opts.push('-c:v:1', 'mjpeg', '-disposition:v:1', 'attached_pic')
  }
  if (name === 'unindexed.avi') writeFileSync(file, ff(...src, ...opts, '-f', 'avi', 'pipe:1'))
  else if (name === 'turned.mov') {
    ff(...src, ...opts, file + '.mov')
    ff('-display_rotation:v:0', '90', '-i', file + '.mov', '-c', 'copy', file)
  } else if (name.startsWith('hevc-layers.')) {
    // Older x265 used a boolean. Current x265 takes a layer count.
    for (const layers of [2, 1]) {
      const params = opts.at(-1).replace('temporal-layers=2', 'temporal-layers=' + layers)
      ff('-y', ...src, ...opts.slice(0, -1), params, file)
      const trace = spawnSync('ffmpeg', ['-nostdin', '-v', 'info', '-i', file, '-map', '0:v:0',
        '-c', 'copy', '-bsf:v', 'trace_headers', '-f', 'null', '-'], { encoding: 'utf8', timeout: 10000 })
      if (trace.status === 0 && /sps_max_sub_layers_minus1 .* = [1-6]/.test(trace.stderr) &&
          /nuh_temporal_id_plus1 .* = [2-7]/.test(trace.stderr)) return
    }
    throw Error('expected temporal layers in the SPS and pictures')
  } else ff(...src, ...opts, file)
}

// Keep the original pixel layout, including high bit depth, and use the
// same clock as the player. V excludes a cover picture.
function trial(name) {
  const file = join(dir, name)
  make(name, file)
  const { streams, format: container, frames: decoded } = JSON.parse(execFileSync('ffprobe', ['-v', 'error',
    '-show_streams', '-show_format', '-show_entries', 'frame=stream_index,key_frame,pkt_pos', '-of', 'json', file], { timeout: 10000 }))
  const video = streams.filter(s => s.codec_type === 'video' && !s.disposition.attached_pic)
  const pictures = decoded.filter(f => f.stream_index === video[0].index)
  // A picture displayed before the keyframe needs a packet stored after it.
  if (name === 'open.mp4' && !pictures.some((p, i) => i && p.key_frame && +pictures[i - 1].pkt_pos > +p.pkt_pos))
    throw Error('expected an open GOP')
  const { width, height, pix_fmt, color_range, sample_aspect_ratio, field_order, side_data_list } = video[0]
  const planar = pix_fmt.replace(/^yuvj/, 'yuv')
  if ((name === 'screen.mkv' || name === 'hevc-444.mkv') && planar !== 'yuv444p' ||
      (name === 'studio.mp4' || name === 'hevc-422.mkv') && planar !== 'yuv422p')
    throw Error('wrong chroma sampling')
  if ((name.startsWith('full.') || name === 'screen.mkv') && color_range !== 'pc') throw Error('expected full range')
  const order = { progressive: 0, tt: 1, bb: 2 }[field_order]
  const angle = side_data_list?.find(x => x.rotation != null)?.rotation ?? 0
  if (name === 'wrap.ts' && !(+container.start_time < 0 && +container.duration > -container.start_time) ||
      name === 'late-video.mp4' && !(+container.start_time === 0 && +video[0].start_time === 0.24 &&
        streams.some(s => s.codec_type === 'audio' && +s.start_time === 0)) ||
      name === 'cover.mp4' && !streams.some(s => s.disposition.attached_pic) ||
      name === 'tracks.mkv' && (video.length !== 2 || streams.filter(s => s.codec_type === 'audio').length !== 2) ||
      name === 'turned.mov' && angle !== 90 || name === 'fields.ts' && field_order !== 'tt' ||
      name === 'bottom.ts' && field_order !== 'bb' ||
      name === 'wide.mp4' && sample_aspect_ratio !== '4:3' || name.startsWith('odd.') && (width !== 95 || height !== 63) ||
      name === 'crop.mp4' && (width !== 92 || height !== 62)) throw Error('missing fixture metadata')
  const ref = ff('-copyts', '-start_at_zero', '-noautorotate', '-i', file, '-map', '0:V:0',
    '-threads', '1', '-fps_mode', 'passthrough', '-enc_time_base', '1:1000000', '-f', 'framehash', '-').toString()
  const frames = ref.split('\n').filter(l => l.startsWith('0,')).map(l => {
    const [, , pts, , bytes, hash] = l.split(/,\s*/)
    return { us: +pts, bytes: +bytes, hash }
  })
  if (!ref.includes('#tb 0: 1/1000000') || frames.length !== 20 || pictures.length !== frames.length) throw Error('bad reference')
  // AVI says the stream starts at zero, but the first decoded picture is
  // one frame later. A goal at zero needs that picture with NEAREST.
  if (name === 'xvid-b.avi' && (!video[0].has_b_frames || +video[0].start_time !== 0 || frames[0].us !== 40000))
    throw Error('expected a delayed first AVI picture')
  const goals = frames.map(f => f.us)
  if (name === 'h264-b.avi') {
    const end = Math.round(+container.duration * 1e6)
    const last = frames.at(-1).us
    if (frames[0].us <= 0 || end !== frames.at(-2).us || last <= end)
      throw Error('expected an AVI with a delayed start and a short container duration')
    goals.push(0, frames[0].us - 1, end + Math.floor((last - end) / 2), last)
  }
  if (name === 'late-video.mp4') {
    const first = frames[0].us
    if (first !== 240000) throw Error('unexpected first picture time')
    // After reaching the end, seek back across the first picture. The
    // helper must mark it NEAREST only for goals before its timestamp.
    goals.push(first - 1, 0, first, first + 1, first - 1)
  }
  goals.push(...jumps(frames.at(-1).us))
  // FFmpeg 7 counts AAC priming in the Matroska start time and 8 does
  // not. Give OPEN the reference clock for this film alone.
  const origin = name === 'tracks.mkv' ? Math.round(+container.start_time * 1e6) : 'auto'
  if (origin !== 'auto' && !Number.isSafeInteger(origin)) throw Error('missing start time')
  // A preview needs a spare slot for FINAL. Keep a one-slot trial too.
  const slots = name === 'plain.mkv' ? '1' : '2'
  const args = [helper, file, String(frames.length), String(origin), slots, ...goals.map(String)]
  const r = spawnSync(driver, args, { timeout: 15000, maxBuffer: 16 << 20 })
  if (r.error) throw r.error
  if (r.status === 2 && !r.stdout.length) {
    if (required.has(name)) throw Error('required decoder refused')
    return 'says no'
  }
  if (r.status !== 0) throw Error(r.stderr.toString().trim() || r.signal || 'helper refused')
  let at = 0, bad = 0, previews = 0, first
  const wrong = why => { bad++; first ??= why }
  function check(want, nearest, label) {
    const end = r.stdout.indexOf(10, at)
    if (end < 0) throw Error('missing picture')
    const line = r.stdout.toString('ascii', at, end)
    at = end + 1
    if (line.startsWith('trouble ')) return wrong(label + ' ' + line)
    const [us, flags, w, h, bits, layout, rotation, field, num, den, range] = line.split(' ').map(Number)
    // KEY alone can precede FINAL. Verify both against their own reference pictures.
    const early = flags === 1
    const final = want
    if (early) {
      previews++
      want = frames.find((f, i) => f.us === us && pictures[i].key_frame)
      if (!want || us > final.us || nearest) throw Error(label + ', invalid preview at ' + us)
    }
    // The player reports color range separately from the plane layout.
    const format = ['', 'yuv420p', 'yuv422p', 'yuv444p'][layout] + (bits === 8 ? '' : bits + 'le')
    if (w !== width || h !== height || format !== planar) throw Error('wrong size or pixel format')
    const pixels = r.stdout.subarray(at, at + want.bytes)
    const hash = createHash('sha256').update(pixels).digest('hex')
    if (us !== want.us || hash !== want.hash || (flags & 8) || Boolean(flags & 16) !== nearest)
      wrong(label + ', got ' + us + '/' + hash.slice(0, 12) + ', wanted ' + want.us + '/' + want.hash.slice(0, 12) + ', flags ' + flags)
    else if (color_range === 'pc' && range !== 2) wrong('lost full range')
    else if (rotation !== (360 - angle) % 360) wrong('lost rotation')
    else if (name === 'wide.mp4' && (!den || num * 3 !== den * 4)) wrong('lost sample aspect ratio')
    else if (order != null && field !== order) wrong(label + ', expected ' + field_order + ', got field ' + field)
    at += want.bytes
    if (early) check(final, nearest, label)
  }
  for (const [i, frame] of frames.entries()) check(frame, i === 0 && frame.us > 0, 'frame ' + i)
  for (const [i, goal] of goals.entries()) {
    const want = frames.findLast(f => f.us <= goal) ?? frames[0]
    check(want, goal < frames[0].us, 'goal ' + i + ' at ' + goal + ' us after ' + (goals[i - 1] ?? 'playback'))
  }
  if (at !== r.stdout.length) throw Error('extra or missing bytes')
  if (bad) throw Error(bad + '/' + (frames.length + goals.length + previews) + ' wrong, first ' + first)
  return previews ? 'works, previews checked: ' + previews : 'works'
}

try {
  execFileSync(process.env.CC ?? 'cc', ['-std=gnu17', '-Wall', '-Wextra', '-O2', join(import.meta.dirname, 'zoo.c'), '-o', driver])
  for (const name of values.quick ? smoke : names.length ? names : all) {
    try { console.log(name, Object.hasOwn(sound, name) ? listen(name) : trial(name)) }
    catch (e) { console.log(name, 'broken', e.message); process.exitCode = 1 }
  }
} finally {
  if (values.keep) console.log('Films in', dir)
  else rmSync(dir, { recursive: true, force: true })
}
