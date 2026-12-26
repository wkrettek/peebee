// Stands in for a desktop's screen saver on a session's D-Bus, and counts who keeps the screen on.
// It knows just enough of D-Bus for that: small messages of texts and numbers.
import { connect } from 'node:net'

const pad = (b, to) => Buffer.concat([b, Buffer.alloc((to - b.length % to) % to)])
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const text = s => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(`${s}\0`)])
const kind = s => Buffer.from([s.length, ...Buffer.from(s), 0])

function message(type, serial, fields, signature = '', body = Buffer.alloc(0)) {
  let f = Buffer.alloc(0)
  for (const [code, k, value] of [...fields, ...signature ? [[8, 'g', signature]] : []]) {
    f = Buffer.concat([pad(f, 8), Buffer.from([code]), kind(k)])
    f = k === 'g' ? Buffer.concat([f, kind(value)]) : Buffer.concat([pad(f, 4), k === 'u' ? u32(value) : text(value)])
  }
  return Buffer.concat([pad(Buffer.concat([Buffer.from([108, type, 0, 1]), u32(body.length), u32(serial), u32(f.length), f]), 8), body])
}

/// `held` is who keeps the screen on now, and `asked` how often anyone did.
export async function screenSaver(path) {
  const held = new Map(), seen = { held, asked: 0, close: () => line.destroy() }
  let serial = 0, inbox = Buffer.alloc(0), last = 0, open
  const ready = new Promise(r => { open = r })
  const line = connect(path); line.on('error', () => {})
  const ask = (member, signature, body) => line.write(message(1, ++serial, [[1, 'o', '/org/freedesktop/DBus'], [2, 's', 'org.freedesktop.DBus'], [3, 's', member], [6, 's', 'org.freedesktop.DBus']], signature, body))
  line.write(`\0AUTH EXTERNAL ${Buffer.from(String(process.getuid())).toString('hex')}\r\nBEGIN\r\n`)
  let welcome = false
  line.on('data', d => {
    inbox = Buffer.concat([inbox, d])
    if (!welcome) {
      const end = inbox.indexOf('\r\n'); if (end < 0) return
      welcome = true; inbox = inbox.subarray(end + 2); ask('Hello'); ask('RequestName', 'su', Buffer.concat([pad(text('org.freedesktop.ScreenSaver'), 4), u32(4)]))
    }
    while (inbox.length >= 16) {
      const head = 16 + Math.ceil(inbox.readUInt32LE(12) / 8) * 8, size = head + inbox.readUInt32LE(4)
      if (inbox.length < size) return
      const m = inbox.subarray(0, size), words = {}; inbox = inbox.subarray(size)
      for (let at = 16; at < 16 + m.readUInt32LE(12);) {
        at = Math.ceil(at / 8) * 8; const code = m[at], k = String.fromCharCode(m[at + 2]); at += 4
        if (k === 'g') { at += m[at] + 2; continue }
        at = Math.ceil(at / 4) * 4; const n = m.readUInt32LE(at); at += 4
        if (k !== 'u') { words[code] = m.toString('utf8', at, at + n); at += n + 1 } else words[code] = n
      }
      if (m[1] === 2 && words[5] === 2) open()
      if (m[1] !== 1) continue
      let answer
      if (words[3] === 'Inhibit') { const n = m.readUInt32LE(head); held.set(++last, m.toString('utf8', head + 4, head + 4 + n)); seen.asked++; answer = u32(last) }
      if (words[3] === 'UnInhibit') held.delete(m.readUInt32LE(head))
      line.write(message(2, ++serial, [[5, 'u', m.readUInt32LE(8)], [6, 's', words[7]]], answer ? 'u' : '', answer))
    }
  })
  await ready
  return seen
}
