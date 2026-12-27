// Speaks our own protocol with the server, as server/talk.blood describes it, for the tests.
import { gunzipSync } from 'node:zlib'
import { until } from './lib.mjs'

const METHODS = { GET: 1, POST: 2, DELETE: 3 }
export const ask = (number, method, path, body = '', packed = true) => {
  const p = Buffer.from(path), b = Buffer.from(body), h = Buffer.alloc(9); h[0] = 2; h.writeUInt32LE(number, 1); h[5] = packed ? 1 : 0; h[6] = METHODS[method] ?? method; h.writeUInt16LE(p.length, 7); return Buffer.concat([h, p, b])
}
const word = kind => n => { const b = Buffer.alloc(5); b[0] = kind; b.writeUInt32LE(n, 1); return b }
export const drop = word(4), more = word(5)

export class Talk {
  /// Opens a socket for whoever `api` is signed in as, with a ticket as a browser does.
  static async open(api) {
    const r = await api.post('/Peebee/Ticket'); if (r.status !== 200) throw Error(`no ticket: ${r.status}`)
    const t = Object.assign(new Talk(), { answers: new Map(), order: [], bytes: 0, last: 0, why: 0 })
    t.w = new WebSocket(`${api.url.replace('http', 'ws')}/socket?ticket=${r.json.Ticket}`, 'peebee.1'); t.w.binaryType = 'arraybuffer'
    t.w.onmessage = m => t.hear(Buffer.from(m.data)); t.w.onclose = e => { t.why = e.code || 1006 }; await new Promise((yes, no) => { t.w.onopen = yes; t.w.onerror = () => no(Error('refused')) }); return t
  }
  hear(b) {
    if (b[0] === 1) { this.version = b.readUInt16LE(1); return }
    if (b[0] !== 3) throw Error(`what is ${b[0]}?`)
    const n = b.readUInt32LE(1), flags = b[5]; let at = 6
    if (flags & 1) { if (this.answers.has(n)) throw Error(`${n} begins twice`); const k = b[8]; this.answers.set(n, { status: b.readUInt16LE(6), type: b.subarray(9, 9 + k).toString(), packed: !!(flags & 4), parts: [], done: false }); at = 9 + k }
    const a = this.answers.get(n); if (!a || a.done) throw Error(`a part of ${n} out of place`)
    a.parts.push(b.subarray(at)); this.bytes += b.length - at; this.order.push(n); if (flags & 2) { a.done = true; const all = Buffer.concat(a.parts); a.text = (a.packed ? gunzipSync(all) : all).toString() }
  }
  say(b) { this.w.send(b) }
  /// Asks, and waits for the whole answer.
  async call(method, path, body, packed) { const n = ++this.last; this.say(ask(n, method, path, body === undefined ? '' : JSON.stringify(body), packed)); return until(`the answer to ${path}`, () => { if (this.why) throw Error(`closed: ${this.why}`); const a = this.answers.get(n); return a?.done && a }, 5000) }
  over() { return until('the socket to end', () => this.why, 3000) }
  close() { this.w.close() }
}
