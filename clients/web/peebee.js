// The browser's half of the client. The app (WebAssembly) decides everything. This does what it
// asks for: requests, remembering the sign-in, and telling screen readers what is on the canvas.
import { start } from './host.js'
import { EV } from './abi.js'
import { abilities, player } from './player.js'

const read = key => { try { return localStorage.getItem(key) ?? '' } catch { return '' } }
const write = (key, text) => { try { text === null ? localStorage.removeItem(key) : localStorage.setItem(key, text) } catch { /* Private windows may refuse. Then you sign in each time. */ } }
const encoder = new TextEncoder(), decoder = new TextDecoder()
const words = document.getElementById('words'), access = document.getElementById('access')

let ui, send
// Hands JSON to one of the app's functions.
function give(fn, value) {
  const bytes = encoder.encode(JSON.stringify(value)), at = ui.exports.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0
  new Uint8Array(ui.exports.memory.buffer, at, bytes.length).set(bytes)
  try { return ui.exports[fn](ui.handle, at, bytes.length) } finally { ui.exports.blood_free(at, Math.max(bytes.length, 1)) }
}
// Takes the JSON that one of them has ready, or null.
function take(fn) {
  const size = ui.exports[fn](ui.handle) >>> 0
  if (!size) return null
  const at = ui.exports.blood_alloc(size, 16) >>> 0
  try {
    const got = ui.exports.app_read(ui.handle, at, size) >>> 0
    return JSON.parse(decoder.decode(new Uint8Array(ui.exports.memory.buffer, at, got)))
  } finally { ui.exports.blood_free(at, size) }
}

const hear = event => { if (!ui.dead) { give('app_hear', event); send() } }
let leaving = false // A request made while the page closes has to outlive it.
const film = player(document.getElementById('picture'), hear)
const jobs = {
  ...film.jobs,
  async Fetch({ id, method, url, auth, body }) {
    let status = 0, text = ''
    try {
      const res = await fetch(url, { method, headers: { Authorization: auth, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body || undefined, cache: 'no-store', keepalive: leaving })
      text = await res.text()
      status = res.status
    } catch { status = 0 }
    hear({ Reply: { id, status, body: text } })
  },
  Save({ text }) { write('peebee.saved', text) },
  Forget() { write('peebee.saved', null) },
}

// The browser host makes elements for buttons and boxes. Headings, text and pictures are added here.
const TAGS = { heading: 'h2', text: 'p', img: 'span' }, shown = new Map()
function mirror(all) {
  const left = new Set(shown.keys()), count = new Map()
  for (const s of all) {
    if (!TAGS[s.role]) continue
    const n = count.get(s.role + s.name) ?? 0, key = `${s.role}\n${s.name}\n${n}`
    count.set(s.role + s.name, n + 1); left.delete(key)
    let e = shown.get(key)
    if (!e) {
      e = document.createElement(TAGS[s.role]); shown.set(key, e)
      if (s.role === 'text') { e.setAttribute('role', 'paragraph'); e.textContent = s.name } else if (s.role === 'img') { e.setAttribute('role', 'img'); e.setAttribute('aria-label', s.name) } else e.textContent = s.name
    }
    if (s.value) e.setAttribute('aria-valuetext', s.value); else e.removeAttribute('aria-valuetext')
    e.style.cssText = `left:${s.x}px;top:${s.y}px;width:${s.w}px;height:${s.h}px`
    if (e.parentNode !== words) words.append(e)
  }
  for (const key of left) { shown.get(key).remove(); shown.delete(key) }
}
// The app already sends dots, never the password. This makes the browser treat the box as one.
function guard() {
  for (const e of document.querySelectorAll('input')) {
    const secret = e.getAttribute('aria-label') === 'Password'
    if (secret && e.type !== 'password') { e.type = 'password'; e.autocomplete = 'off' }
    if (e.getAttribute('aria-label') === 'Name') e.autocomplete = 'username'
  }
  // The host only knows buttons.
  for (const e of document.querySelectorAll('button[aria-label="Position"]')) {
    e.setAttribute('role', 'slider')
    e.setAttribute('aria-valuetext', e.getAttribute('aria-description') ?? '')
  }
}
let due = 0
function work() {
  for (const job of take('app_todo') ?? []) {
    // One variant of the app's `Do`: {"Fetch":{...}}, or just "Forget" when it carries nothing.
    const [name, data] = typeof job === 'string' ? [job, {}] : Object.entries(job)[0]
    queueMicrotask(() => jobs[name](data))
  }
}
function onFrame(frame) {
  if (!ui) return
  work()
  film.place(frame.surfaces)
  guard()
  due ||= requestAnimationFrame(() => { due = 0; if (!ui.dead) mirror(take('app_seen') ?? []) })
}

function deviceId() {
  let id = read('peebee.device')
  if (!id) { id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); write('peebee.device', id) }
  return id
}
const browser = () => (navigator.userAgent.match(/(Firefox|Edg|Chrome|Safari)\//)?.[1] ?? 'Browser').replace('Edg', 'Edge')

try {
  const app = await start({ captureScroll: true, onFrame })
  ;({ ui, send } = app)
  give('app_start', { server: location.origin, client: 'Peebee Web', device: browser(), device_id: deviceId(), version: '0.1.0', saved: read('peebee.saved'), can: JSON.stringify(abilities()) })
  send()
  // The host keeps arrow keys for moving between controls. In the player they move the film. These are
  // `HOST_KEY_LEFT` and `HOST_KEY_RIGHT` in Blood's `ui`.
  const arrows = { ArrowLeft: 0xF702, ArrowRight: 0xF703 }
  addEventListener('keydown', e => {
    if (!film.shown() || !arrows[e.key] || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    e.preventDefault()
    if (!e.repeat) send(EV.key, 0, arrows[e.key])
  }, true)
  addEventListener('pagehide', () => { leaving = true; hear('Closing') })
  addEventListener('pageshow', () => { leaving = false })
  // Boxes keep their keys to themselves. These two belong to the app.
  for (const box of [access, document.getElementById('access-overlay')]) {
    box?.addEventListener('keydown', e => {
      if (e.target.tagName !== 'INPUT' || e.isComposing) return
      if (e.key === 'Enter') { e.preventDefault(); send(EV.key, 0, 13) } else if (e.key === 'Escape') { e.preventDefault(); send(EV.key, 0, 27) }
    })
  }
} catch (err) {
  const e = document.createElement('p')
  e.id = 'error'; e.setAttribute('role', 'alert'); e.textContent = `Peebee could not start: ${err.message}`
  document.body.append(e)
  throw err
}
