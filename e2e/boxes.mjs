// Pictures for tests: subtitles that are one box in one colour, where it is in a frame, and patches of known light.
import { execFileSync } from 'node:child_process'

/// A Blu-ray subtitle (PGS) with a box for each [from, to, x, y, width, height], on a picture W by H.
export function sup(W, H, boxes) {
  const out = [], u16 = n => [n >> 8 & 255, n & 255], u24 = n => [n >> 16 & 255, ...u16(n & 65535)]
  const part = (type, at, body) => { const h = Buffer.alloc(13); h.write('PG'); h.writeUInt32BE(Math.round(at * 90000), 2); h[10] = type; h.writeUInt16BE(body.length, 11); out.push(h, Buffer.from(body)) }
  let n = 0
  for (const [from, to, x, y, w, h] of boxes) {
    const place = [1, 0, ...u16(x), ...u16(y), ...u16(w), ...u16(h)], line = [0, 0xc0 | w >> 8, w & 255, 1, 0, 0], data = [...u16(w), ...u16(h), ...Array(h).fill(line).flat()]
    part(0x16, from, [...u16(W), ...u16(H), 0x10, ...u16(n++), 0x80, 0, 0, 1, ...u16(0), 0, 0, ...u16(x), ...u16(y)]); part(0x17, from, place)
    part(0x14, from, [0, 0, 1, 235, 128, 128, 255]); part(0x15, from, [...u16(0), 0, 0xc0, ...u24(data.length), ...data]); part(0x80, from, [])
    part(0x16, to, [...u16(W), ...u16(H), 0x10, ...u16(n++), 0, 0, 0, 0]); part(0x17, to, place); part(0x80, to, [])
  }
  return Buffer.concat(out)
}

/// Where a dark video shows something bright, `seconds` after its first picture: [x, y, width, height] or null.
export function bright(file, seconds) {
  const of = what => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', `stream=${what}`, '-of', 'csv=p=0', file]).toString().trim().split('\n')[0].split(',').map(Number)
  const [width] = of('width'), [start] = of('start_time')
  const b = execFileSync('ffmpeg', ['-v', 'quiet', '-copyts', '-i', file, '-vf', `select=gte(t\\,${start + seconds})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1e8 })
  const xs = [], ys = []; b.forEach((v, i) => { if (v > 120) { xs.push(i % width); ys.push(Math.floor(i / width)) } })
  if (!xs.length) return null
  const [x, y] = [Math.min(...xs), Math.min(...ys)]; return [x, y, Math.max(...xs) - x + 1, Math.max(...ys) - y + 1]
}

/// One 10-bit picture (yuv420p10le, BT.2020) with an upright bar for each colour, given as light in nits on
/// BT.709's red, green and blue. `kind` is `pq` for HDR10 or `hlg`, meant for a screen of 1,000 nits.
export function lights(kind, width, height, colours) {
  const pq = nits => { const y = (nits / 10000) ** 0.1593017578125; return ((0.8359375 + 18.8515625 * y) / (1 + 18.6875 * y)) ** 78.84375 }
  const coded = ([r, g, b]) => {
    const wide = [0.6274 * r + 0.3293 * g + 0.0433 * b, 0.0691 * r + 0.9195 * g + 0.0114 * b, 0.0164 * r + 0.088 * g + 0.8956 * b], luma = v => 0.2627 * v[0] + 0.678 * v[1] + 0.0593 * v[2]
    if (kind === 'pq') return wide.map(pq)
    const y = luma(wide); return wide.map(v => { const s = y > 0 ? (y / 1000) ** (1 / 1.2 - 1) * v / 1000 : 0; return s <= 1 / 12 ? Math.sqrt(3 * s) : 0.17883277 * Math.log(12 * s - 0.28466892) + 0.55991073 })
  }
  const codes = colours.map(c => { const [r, g, b] = coded(c), y = 0.2627 * r + 0.678 * g + 0.0593 * b; return [64 + 876 * y, 512 + 896 * (b - y) / 1.8814, 512 + 896 * (r - y) / 1.4746].map(Math.round) })
  const plane = (w, h, n) => { const out = Buffer.alloc(w * h * 2); for (let i = 0; i < w * h; i++) out.writeUInt16LE(codes[Math.floor(i % w * codes.length / w)][n], i * 2); return out }
  return Buffer.concat([plane(width, height, 0), plane(width / 2, height / 2, 1), plane(width / 2, height / 2, 2)])
}

/// The colours of `count` upright bars in a video's first picture, or the part of it that `crop` cuts out, each
/// as [red, green, blue].
export function bars(file, count, crop = '') {
  const b = execFileSync('ffmpeg', ['-v', 'quiet', '-i', file, '-frames:v', '1', '-vf', `${crop}format=rgb24,crop=iw:2:0:ih/2,scale=${count * 9}:1:flags=neighbor`, '-f', 'rawvideo', '-'])
  return Array.from({ length: count }, (_, n) => [...b.subarray((n * 9 + 4) * 3, (n * 9 + 4) * 3 + 3)])
}
