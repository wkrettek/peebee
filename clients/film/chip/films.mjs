// Makes the six short films for the check of the graphics chip, and a list of what each picture has to look like.
//   node clients/film/chip/films.mjs FOLDER [--small]     small ones are for trying the check itself, with false.c. They come
//                                                         with the finished pictures, which that driver hands out
// films.txt has a line for each film, `film NAME FILE WIDTH HEIGHT BITS PICTURES`, and below it the MD5 of each picture in
// the order in which they are shown, as planar YUV. The ffmpeg program decoded them on the processor.
import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const to = process.argv[2], small = process.argv[3] === '--small', N = 72; if (!to) { console.error('node clients/film/chip/films.mjs FOLDER'); process.exit(2) }
mkdirSync(to, { recursive: true })
// Things that move and turn, with fine lines, so that a wrong picture is never right by chance. A keyframe every 2 s.
const scene = (w, h) => `testsrc2=s=${w}x${h}:r=24:d=${N / 24},rotate=0.05*t:c=gray`
const films = [
  ['H.264 1080p', 'a.mp4', 1920, 1080, 8, ['-c:v', 'libx264', '-preset', 'medium', '-crf', '28', '-bf', '3', '-g', '48']],
  ['H.264 1080i, as on television', 'b.mkv', 1920, 1080, 8, ['-c:v', 'libx264', '-preset', 'medium', '-crf', '28', '-bf', '3', '-g', '48', '-flags', '+ildct+ilme', '-x264-params', 'tff=1']],
  ['HEVC 1080p', 'c.mkv', 1920, 1080, 8, ['-c:v', 'libx265', '-preset', 'fast', '-crf', '30', '-x265-params', 'log-level=error:keyint=48']],
  ['HEVC 4K, 10 bits', 'd.mkv', 3840, 2160, 10, ['-c:v', 'libx265', '-preset', 'fast', '-crf', '32', '-x265-params', 'log-level=error:keyint=48']],
  ['VP9 1080p', 'e.mkv', 1920, 1080, 8, ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '5', '-b:v', '0', '-crf', '40', '-g', '48', '-row-mt', '1']],
  ['AV1 1080p, 10 bits', 'f.mkv', 1920, 1080, 10, ['-c:v', 'libsvtav1', '-preset', '9', '-crf', '40', '-g', '48']],
]
let list = ''
for (const [name, file, W, H, bits, how] of films) {
  const [w, h] = small ? [W / 6 + (file === 'b.mkv' ? 32 : 0), H / 6] : [W, H]
  const format = bits === 10 ? 'yuv420p10le' : 'yuv420p', at = join(to, file)
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', scene(w, h), '-pix_fmt', format, ...how, '-an', '-fflags', '+bitexact', at], { stdio: ['ignore', 'inherit', 'inherit'] })
  const sums = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', at, '-fps_mode', 'passthrough', '-pix_fmt', format, '-f', 'framemd5', '-'], { encoding: 'utf8' }).split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split(',').at(-1).trim())
  if (sums.length !== N || new Set(sums).size !== N) throw Error(`${name}: ${sums.length} pictures, ${new Set(sums).size} of them different, and not ${N}`)
  if (small) execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', at, '-fps_mode', 'passthrough', '-vf', `pad=${w}:${Math.ceil(h / 16) * 16}`, '-pix_fmt', bits === 10 ? 'p010le' : 'nv12', '-f', 'rawvideo', join(to, `${name.replace(/[ ,].*/, '').replace('.', '').toLowerCase()}-${w}.raw`)])
  list += `film|${name}|${file}|${w}|${h}|${bits}|${N}\n${sums.join('\n')}\n`; console.log(`${name}: ${(statSync(at).size / 1024).toFixed()} KB`)
}
writeFileSync(join(to, 'films.part'), list); renameSync(join(to, 'films.part'), join(to, 'films.txt'))
