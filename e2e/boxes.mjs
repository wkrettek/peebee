// Picture subtitles for tests: one box in one colour, and where it is in a frame.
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
