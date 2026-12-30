// The browser's half of the client. The app (WebAssembly) decides everything. This does what it
// asks for: requests, remembering the sign-in, and telling screen readers what is on the canvas.
import { start } from './host.js'
import { hasOverlayQuads } from './render.js'
import { EV } from './abi.js'
import { abilities, player } from './player.js'
import { finger } from './finger.js'

const read = key => { try { return localStorage.getItem(key) ?? '' } catch { return '' } }
const write = (key, text) => { try { text === null ? localStorage.removeItem(key) : localStorage.setItem(key, text) } catch { /* Private windows may refuse. Then you sign in each time. */ } }
const encoder = new TextEncoder(), decoder = new TextDecoder()
const words = document.getElementById('words'), access = document.getElementById('access')

let ui, send, announce = () => {}
// HTTP bodies go straight to the app. Other events are JSON.
function give(fn, value, ...args) {
  const bytes = encoder.encode(fn === 'app_reply' ? value : JSON.stringify(value)), at = ui.exports.blood_alloc(Math.max(bytes.length, 1), 16) >>> 0
  new Uint8Array(ui.exports.memory.buffer, at, bytes.length).set(bytes)
  try { return ui.exports[fn](ui.handle, ...args, at, bytes.length) } finally { ui.exports.blood_free(at, Math.max(bytes.length, 1)) }
}
// Takes the JSON that one of them has ready, or null.
function take(fn, ...args) {
  const size = ui.exports[fn](ui.handle, ...args) >>> 0
  if (!size) return null
  const at = ui.exports.blood_alloc(size, 16) >>> 0
  try {
    const got = ui.exports.app_read(ui.handle, at, size) >>> 0
    if (!got) return null
    return JSON.parse(decoder.decode(new Uint8Array(ui.exports.memory.buffer, at, got)))
  } finally { ui.exports.blood_free(at, size) }
}

const screenSize = () => `${innerWidth}x${innerHeight} of ${window.screen.width}x${window.screen.height}`
const hear = event => { if (!ui.dead) { give('app_hear', event); send() } }
const reply = ({ id, status, body }) => { if (!ui.dead) { give('app_reply', body, BigInt(id), BigInt(status)); send() } }
// Apply only this tab's changes, keeping the newest choices last.
function choices(saved, before, after, key, limit) {
  const old = new Map(before.map(row => [row[key], row]))
  const changed = after.filter(row => {
    if (JSON.stringify(old.get(row[key])) !== JSON.stringify(row)) return true
    old.delete(row[key])
    return false
  })
  const replaced = new Set([...old.keys(), ...changed.map(row => row[key])])
  return saved.filter(row => row && !replaced.has(row[key])).concat(changed).slice(-limit)
}

let likes
let mine = read('peebee.saved') // The sign-in that this tab has.
let leaving = false // A request made while the page closes has to outlive it.
const film = player(document.getElementById('picture'), hear)
// Pictures come in many at a time, so they are told together, once a frame.
let arrived = []
function framed(url, generation, id, pixels = 0) {
  arrived.push({ Picture: { url, generation, id, pixels } })
  if (arrived.length > 1) return
  requestAnimationFrame(() => {
    const all = arrived
    arrived = []
    if (ui.dead) return
    for (const event of all) give('app_hear', event)
    send()
  })
}
// In Firefox the tab can disappear before its last fetch even starts, despite keepalive.
// A shared worker already listening when the tab closes can make that one request.
let stop
function prepareStop() {
  if (stop || browser() !== 'Firefox') return
  try {
    if (!window.SharedWorker) return
    const worker = new SharedWorker(new URL('./stopped.js', import.meta.url))
    const channel = { port: worker.port, ready: false }
    worker.onerror = () => { channel.ready = false }
    channel.port.onmessage = ({ data }) => {
      if (data === 'ready') channel.ready = true
      else reply(data) // The browser may bring the page back.
    }
    stop = channel
  } catch { /* If workers are blocked the tab can still try. */ }
}
// The socket by which the server says what is new. A browser can send no sign-in with one but in its address, as Jellyfin's own web app does.
let tuned = null, socket = null, unseen
function tune() {
  clearInterval(socket?.beat); if (socket) { socket.onmessage = socket.onclose = socket.onopen = null; socket.close() } socket = null
  if (!tuned || document.hidden) return
  const token = /Token="([^"]*)"/.exec(tuned.auth)?.[1] ?? '', device = /DeviceId="([^"]*)"/.exec(tuned.auth)?.[1] ?? ''
  let s; try { s = new WebSocket(`${tuned.url.replace(/^http/, 'ws')}?ApiKey=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(device)}`) } catch { return hear('Deaf') }
  socket = s
  let held = false
  s.onmessage = ({ data }) => {
    if (s !== socket || typeof data !== 'string') return
    const beat = data.length < 200 && data.includes('"KeepAlive"')
    if (!beat || !held) hear({ Told: { text: data } })
    held ||= beat
  }
  s.onclose = () => { clearInterval(s.beat); if (s === socket) { socket = null; hear('Deaf') } }
  s.onopen = () => {
    if (s !== socket) return
    s.beat = setInterval(() => {
      if (s !== socket) clearInterval(s.beat)
      else if (s.readyState === WebSocket.OPEN) s.send('{"MessageType":"KeepAlive"}')
    }, 30000)
  }
}
// Nothing comes and goes for a page that nobody has looked at for a minute. The first message after that has the page look again.
document.addEventListener('visibilitychange', () => {
  clearTimeout(unseen)
  if (document.hidden) unseen = setTimeout(tune, 60000)
  else if (tuned && !socket) tune()
})
const wakes = []
function wakeUp() {
  wakes.forEach((wake, id) => { if (wake?.due && !document.hidden) { wakes[id] = null; hear({ Awake: { id } }) } })
}
document.addEventListener('visibilitychange', wakeUp)
const jobs = {
  ...film.jobs,
  Play(data) { prepareStop(); return film.jobs.Play(data) },
  async Fetch({ id, method, url, auth, body, within }) {
    let status = 0, text = ''
    try {
      const signal = within && !leaving ? AbortSignal.timeout(within) : undefined
      const options = { method, signal, headers: { Authorization: auth, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body || undefined, cache: 'no-store', keepalive: leaving }
      if (leaving && stop?.ready && url === location.origin + '/Sessions/Playing/Stopped') {
        try { return stop.port.postMessage({ id, options }) } catch { /* Try from the tab. */ }
      }
      const res = await fetch(url, options)
      text = await res.text()
      status = res.status
    } catch { status = 0 }
    reply({ id, status, body: text })
  },
  Wake({ id, after }) {
    clearTimeout(wakes[id]?.timer)
    const wake = wakes[id] = { timer: setTimeout(() => { wake.due = true; wakeUp() }, after) }
  },
  Listen({ url, auth }) { tuned = url && { url, auth }; tune() },
  Save({ text }) { mine = text; write('peebee.saved', text) },
  // Another tab may have signed in again since, and that isn't ours to forget.
  Keep({ text }) {
    // Preserve settings saved by another tab unless this one changed them.
    const next = JSON.parse(text), merged = { ...next }
    let saved
    try { saved = JSON.parse(read('peebee.kept')) } catch {}
    for (const key of Object.keys(next)) {
      if (saved?.[key] === undefined) continue
      if (JSON.stringify(likes[key]) === JSON.stringify(next[key])) merged[key] = saved[key]
      else if (key === 'orders' && Array.isArray(saved.orders)) merged.orders = choices(saved.orders, likes.orders, next.orders, 'library', 50)
      else if (key === 'shows' && Array.isArray(saved.shows)) merged.shows = choices(saved.shows, likes.shows, next.shows, 'show', 500)
    }
    likes = next
    write('peebee.kept', JSON.stringify(merged))
  },
  Forget() { if (read('peebee.saved') === mine) { mine = ''; write('peebee.saved', null) } },
  // Sheets of previews may have to be made first. Those of a film that was left are of no use any more, and a browser only has six
  // connections to a server.
  Stop() {
    stop?.port.close(); stop = null
    film.jobs.Stop()
    for (const img of ahead) { img.onload = img.onerror = null; img.src = '' }
    ahead.clear()
  },
  Picture({ url, width, height, behind, generation }) {
    const img = new Image(); img.alt = ''; img.decoding = 'async'
    if (!width) ahead.add(img)
    else img.className = behind ? 'backdrop' : width === height ? 'avatar' : 'poster'
    img.onload = () => { ahead.delete(img); const id = ++lastPicture; pictures.set(id, img); framed(url, generation, id, img.naturalWidth * img.naturalHeight) }
    img.onerror = () => { ahead.delete(img); framed(url, generation, 0) }
    img.src = url
  },
  Drop({ id }) { pictures.delete(id) },
  Gather({ details }) {
    const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
    hear({ Gathered: { id, ...details ? { name: 'Web', system: navigator.userAgent, screen: `${screenSize()}, ${devicePixelRatio} dots each`, driver: '' } : {} } })
  },
  // A browser that blocks it leaves the button "Open GitHub", and that press is allowed.
  Browse({ url }) { window.open(url, '_blank', 'noopener') },
  async Copy({ id, text }) {
    let ok = false
    try { await navigator.clipboard.writeText(text); ok = true } catch {}
    hear({ Copied: { id, ok } })
  },
}

// Pictures lie over the canvas, in the places the app keeps free for them. Only the wide one behind a page is under it. A film can be in two rows
// at once, so each place has an element of its own. Those in one list are on one sheet, behind a window
// that cuts them off where the list ends. Scrolling moves the sheet: moving each picture has Chrome lay
// them out and paint them again for every frame.
const pictures = new Map(), hung = new Map(), sheets = new Map()
let lastPicture = 0
// `ICON` in app/look.blood.
pictures.set(2_000_000_001, Object.assign(new Image(), { src: 'favicon.svg' }))
// What home draws over its wide pictures, which would hide it on the canvas: `SIGN_PLAY` and what follows it in app/home.blood.
const drawn = (size, inside) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" preserveAspectRatio="none">${inside}</svg>`)}`
const playSign = (face, ink) => drawn(40, `<circle cx="20" cy="20" r="20" fill="${face}" fill-opacity=".85"/><path d="M16 12L29 20L16 28Z" fill="${ink}"/>`)
const watchedSign = drawn(24, `<circle cx="12" cy="12" r="12" fill="#2f7a78"/><path d="M6.5 12.5L10.2 16.2L17.5 8.5" fill="none" stroke="#fbebcb" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`)
const signs = [playSign('#dd2144', '#fff'), ...['#0f1d1dd1', '#e0506b'].map(c => drawn(1, `<path d="M0 0H1V1H0Z" fill="${c}"/>`)), playSign('#ecb263', '#2b1a16'), watchedSign]
signs.forEach((src, n) => pictures.set(2_000_000_002 + n, Object.assign(new Image(), { src, className: 'sign' })))
// The canvas renderer in the browser doesn't draw strokes. Use the same points as the window.
const mark = 2_000_000_100, dimMark = 2_000_000_150
function playerMark(slot) {
  const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag)
  const icon = svg('svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('class', 'player-mark')
  if (slot > dimMark) icon.setAttribute('opacity', '0.45')
  const number = slot - (slot > dimMark ? dimMark : mark)
  if (number > 20 && number <= 40) {
    const ring = drawn(48, `<circle cx="24" cy="24" r="22" fill="none" stroke="#e9a54e" stroke-width="3" pathLength="20" stroke-dasharray="${number - 20} 20" transform="rotate(-90 24 24)"/>`)
    pictures.set(slot, Object.assign(new Image(), { src: ring, className: 'sign' }))
    return
  }
  for (const [width, ...points] of take('app_mark', number) ?? []) {
    const line = svg('polyline')
    if (number === 1 || number === 2) line.setAttribute('stroke', 'black') // Play and pause
    line.setAttribute('points', points.join(' ')); line.setAttribute('stroke-width', width)
    icon.append(line)
  }
  pictures.set(slot, icon)
}
const ahead = new Set()
function sheet(under, x, y, w, h) {
  const key = (w || h ? `${x} ${y} ${w} ${h}` : '') + under
  let s = sheets.get(key)
  if (!s) {
    s = { window: document.createElement('div'), sheet: document.createElement('div'), x: 0, y: 0, dx: w || h ? x : 0, dy: w || h ? y : 0 }
    // An empty clip means none.
    s.window.style.cssText = w || h ? `left:${x}px;top:${y}px;width:${w}px;height:${h}px` : 'inset:0'
    s.window.append(s.sheet); document.getElementById(under || 'pictures').append(s.window); sheets.set(key, s)
  }
  return s
}
function hang(places) {
  const left = new Set(hung.keys()), count = new Map(), used = new Set()
  for (const { slotId, visible, rect: [x, y, w, h], clip } of places) {
    if (slotId > mark && slotId < mark + 100 && !pictures.has(slotId)) playerMark(slotId)
    const picture = pictures.get(slotId)
    if (!picture || !visible) continue
    const n = count.get(slotId) ?? 0, key = `${slotId}/${n}`, on = sheet(picture.classList.contains('backdrop') ? 'behind' : '', ...clip)
    count.set(slotId, n + 1); left.delete(key)
    let p = hung.get(key)
    if (!p) { p = { img: picture.cloneNode(true) }; hung.set(key, p) }
    // The first one that was there already tells how far its sheet has moved.
    if (!used.has(on)) {
      used.add(on)
      if (p.on === on) { on.x = x - on.dx - p.x; on.y = y - on.dy - p.y }
      on.sheet.style.transform = `translate(${on.x}px,${on.y}px)`
    }
    const at = [x - on.dx - on.x, y - on.dy - on.y]
    if (p.on !== on || Math.abs(p.x - at[0]) > 0.01 || Math.abs(p.y - at[1]) > 0.01 || p.w !== w || p.h !== h) {
      if (p.on !== on) on.sheet.append(p.img)
      Object.assign(p, { on, x: at[0], y: at[1], w, h })
      p.img.style.cssText = `left:${p.x}px;top:${p.y}px;width:${w}px;height:${h}px`
    }
  }
  for (const key of left) { hung.get(key).img.remove(); hung.delete(key) }
  for (const [key, s] of sheets) if (!used.has(s)) { s.window.remove(); sheets.delete(key) }
}

// Four canvases as large as the window cost time for each frame of a film under them, even with nothing
// on them.
const layers = [['overlay', true], ['overlay-labels', true], ['back', false], ['labels', false]]
function bare(frame) {
  const over = hasOverlayQuads(frame) || frame.runs.some(r => r.overlay), empty = !frame.count && !frame.runs.length
  for (const [id, above] of layers) {
    const e = document.getElementById(id), hide = above ? !over : empty
    if (e && e.hidden !== hide) e.hidden = hide
  }
}

// The browser host makes elements for buttons and boxes. Headings, text and pictures are added here.
const TAGS = { heading: 'h2', text: 'p', img: 'span', alert: 'p', status: 'p' }, shown = new Map()
let screen = null
function mirror(all) {
  const left = new Set(shown.keys()), count = new Map()
  for (const s of all) {
    if (!TAGS[s.role]) continue
    const n = count.get(s.role + s.name) ?? 0, key = `${s.role}\n${s.name}\n${n}`
    count.set(s.role + s.name, n + 1); left.delete(key)
    let e = shown.get(key)
    if (!e) {
      e = document.createElement(TAGS[s.role]); shown.set(key, e)
      if (s.role === 'text') { e.setAttribute('role', 'paragraph'); e.textContent = s.name }
      else if (s.role === 'alert') { e.setAttribute('role', s.role); e.textContent = s.name }
      else if (s.role === 'status') {
        // A status is itself a live region. Put it on the page before filling it so a screen
        // reader hears the change. A copy in the page announcer would outlive Undo.
        e.setAttribute('role', s.role)
        setTimeout(() => { if (e.isConnected) e.textContent = s.name }, 0)
      }
      else if (s.role === 'img') { e.setAttribute('role', 'img'); e.setAttribute('aria-label', s.name) } else e.textContent = s.name
    }
    if (s.value) e.setAttribute('aria-valuetext', s.value); else e.removeAttribute('aria-valuetext')
    e.style.cssText = `left:${s.x}px;top:${s.y}px;width:${s.w}px;height:${s.h}px`
    if (e.parentNode !== words) words.append(e)
  }
  for (const key of left) { shown.get(key).remove(); shown.delete(key) }
  // The page never loads again, so nothing else says that this is another screen.
  const title = all.find(s => s.role === 'heading')?.name ?? ''
  if (title && title !== screen) {
    document.title = title === 'Peebee' ? title : `${title} - Peebee`; if (screen !== null) announce(title); screen = title
  }
}
// The app already sends dots, never the password. This makes the browser treat the box as one.
function guard() {
  for (const e of document.querySelectorAll('input')) {
    const secret = /^Password| (password|token)$/.test(e.getAttribute('aria-label') ?? '')
    if (secret && e.type !== 'password') { e.type = 'password'; e.autocomplete = 'off' }
    if (e.getAttribute('aria-label') === 'Name') e.autocomplete = 'username'
  }
  // The host only knows buttons.
  for (const e of document.querySelectorAll('button[aria-label="Position"], button[aria-label="Volume"]')) {
    e.setAttribute('role', 'slider')
    e.setAttribute('aria-valuetext', e.getAttribute('aria-description') ?? '')
  }
}
let due = 0
function work() {
  for (const job of take('app_todo') ?? []) {
    // One variant of the app's `Do`: {"Fetch":{...}}, or just "Forget" when it carries nothing.
    const [name, data] = typeof job === 'string' ? [job, {}] : Object.entries(job)[0]
    // Start the last requests before the browser tears the page down.
    if (leaving && name === 'Fetch') jobs.Fetch(data)
    else queueMicrotask(() => jobs[name](data))
  }
}
// The host only makes buttons for what is in the window. When the one with the focus leaves it, the app
// still knows, but the browser gives the focus to the page, and the host doesn't take it back from there.
// So the surface holds it until there is a button again.
const surface = document.getElementById('surface')
let away = false
function hold(id) {
  const at = document.activeElement
  away = !!id && (at === document.body || at === surface)
  if (!away) return
  const button = document.querySelector(`#access [data-id="${id.toString(16).padStart(16, '0')}"]`)
  if (button || at !== surface) (button ?? surface).focus({ preventScroll: true })
  away = !button
}

// The browser's history has one entry for each screen from home on, and each keeps the way to it, which
// a reload keeps too. So Back in the browser is the app's own Back, and the other way round.
let trail = [], moving = 0, started = false
const common = (a, b) => { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n }
const page = step => step ? `#/${step.replace(/^play\//, 'item/')}` : location.pathname + location.search
function arrive() { clearTimeout(moving); moving = 0 }
/// Makes the history fit the app. Going back in it takes a moment, and ends in `popstate`.
function settle() {
  if (moving) return
  const have = history.state?.trail ?? [], n = common(have, trail)
  if (n < have.length) {
    // If there was nothing to go back to, this entry has to do.
    moving = setTimeout(() => { moving = 0; history.replaceState({ trail }, '', page(trail.at(-1))) }, 1000)
    history.go(n - have.length)
  } else for (let i = n; i < trail.length; i++) history.pushState({ trail: trail.slice(0, i + 1) }, '', page(trail[i]))
}
addEventListener('popstate', () => {
  if (!ui || ui.dead) return
  if (moving) { arrive(); settle(); return }
  // Someone wrote an address by hand.
  if (!Array.isArray(history.state?.trail)) { location.reload(); return }
  const to = history.state.trail, n = common(trail, to)
  // Reconcile once. An intermediate screen would replace the browser's Forward entries.
  const back = trail.length - n
  hear({ Follow: { back, trail: to.slice(n) } })
  // Back closed a Settings form. Reuse its parent entry so Forward still works.
  if (back === 1 && n === to.length && trail.length === n + 1) {
    moving = setTimeout(arrive, 1000)
    history.forward()
  } else settle()
})

// Firefox has the Tab key go on from where a box was that is gone, and leaves out what is above it.
let typing = null
function forget() {
  if (typing && !typing.isConnected) getSelection()?.removeAllRanges()
  typing = document.activeElement?.tagName === 'INPUT' ? document.activeElement : null
}

const onSlider = (x, y) => [...access.querySelectorAll('[role="slider"]')].some(e => {
  const r = e.getBoundingClientRect()
  return x >= r.left && x < r.right && y >= r.top && y < r.bottom
})

let wheelVolume = false, playerList = false, wheel = 0
function syncCursor() {
  const state = ui.exports.app_cursor(ui.handle)
  wheelVolume = !!(state & 8)
  if (!wheelVolume) wheel = 0
  playerList = !!(state & 16)
  const shape = state & 7
  document.documentElement.classList.toggle('still', shape === 5)
  surface.style.cursor = shape === 1 ? 'pointer' : shape === 2 ? 'text' : 'default'
}

function onFrame(frame) {
  if (!ui) return
  forget()
  if (frame) bare(frame)
  if (frame?.surfaces) { hang(frame.surfaces); film.place(frame.surfaces) }
  syncCursor()
  hold(frame?.focus)
  work()
  const now = take('app_trail')
  if (now) { trail = now; if (started) settle() }
  const plays = take('app_playing')
  if (plays !== null) film.tell(plays || null)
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
  // The host closes the app on pagehide. Give it a chance to save the place first.
  addEventListener('pagehide', () => {
    if (!ui || ui.dead) return
    leaving = true
    give('app_hear', 'Closing')
    work()
  })
  const app = await start({ captureScroll: true, onFrame })
  ;({ ui, send, announce } = app)
  // Where this tab was before a reload, or where the address leads.
  let to = history.state?.trail
  if (!to) { to = [location.hash.slice(2)].filter(Boolean); history.replaceState({ trail: [] }, '', page()) }
  give('app_start', { server: location.origin, client: 'Peebee Web', device: browser(), device_id: deviceId(), version: '0.1.0', saved: mine, kept: read('peebee.kept'), loud: film.loud, quick: true, trail: to, overlays: true, listens: true, reports: true, windowed: !!document.fullscreenEnabled, sharpness: devicePixelRatio, codecs: abilities() })
  likes = take('app_likes')
  started = true
  send(); settle()
  // The host doesn't pass these on. In the player two of them move the film, and in a list they move the
  // focus. They are `HOST_KEY_LEFT` and so on in Blood's `ui`.
  const moves = { ArrowUp: 0xF700, ArrowDown: 0xF701, ArrowLeft: 0xF702, ArrowRight: 0xF703, Home: 0xF729, End: 0xF72B, F8: 0xF70B }
  addEventListener('keydown', e => {
    if (ui.dead) return
    // With no button to have them, these are for the control that is out of the window.
    if (away && (e.key === 'Tab' || e.key === 'Enter') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault(); send(EV.key, e.shiftKey ? 2 : 0, e.key === 'Tab' ? 9 : 13)
      return
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k' && !film.shown() && e.target.tagName !== 'INPUT') {
      e.preventDefault()
      send(EV.key, 0, 47)
      return
    }
    const key = moves[e.key], playing = film.shown()
    if (!key || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    if ((e.key === 'Home' || e.key === 'End') && !e.isComposing && e.target.matches?.('input[aria-label="Search"]')) {
      e.preventDefault()
      const at = e.key === 'Home' ? 0 : e.target.value.length
      e.target.setSelectionRange(at, at)
      return
    }
    if (e.key !== 'F8' && (playing ? !playerList && /Home|End/.test(e.key) : e.target.tagName === 'INPUT')) return
    e.preventDefault()
    // Held down, it goes on through a list, and louder, but a film moves once.
    if (!playing || !e.repeat || /Up|Down/.test(e.key)) send(EV.key, 0, key)
  }, true)
  addEventListener('pageshow', () => { leaving = false })
  // Another tab signed out or in. Tabs are one device to the server, so that ended this tab's sign-in too.
  addEventListener('storage', () => { if (read('peebee.saved') !== mine) location.reload() })
  // A browser fills in the password while the name has the focus, and the app only takes changes to the
  // box that has it. So the box gets the focus for that moment.
  let refocusing = false
  access.addEventListener('input', e => {
    const box = e.target, had = document.activeElement
    if (refocusing || box.tagName !== 'INPUT' || box === had) return
    e.stopPropagation()
    const text = box.value
    refocusing = true
    try {
      box.focus({ preventScroll: true })
      if (document.activeElement === box) { box.value = text; box.dispatchEvent(new Event('input')) }
      if (access.contains(had)) had.focus({ preventScroll: true })
    } finally { refocusing = false }
  }, true)
  // Over a film only its lists and a dialog scroll. The page behind a dialog is inert.
  finger(surface, () => !ui.dead && (!film.shown() || playerList || access.inert), () => ui.exports.app_scrolled(ui.handle),
    (x, y) => ui.exports.app_on_scrollbar(ui.handle, x, y) || !access.inert && onSlider(x, y),
    () => film.shown() || access.inert)
  // After finger has caught taps that stop a glide, before the host routes the press.
  surface.addEventListener('pointerdown', e => {
    if (film.shown() && e.isPrimary && e.button === 0 && e.pointerType !== 'mouse') hear('Touched')
  }, true)
  // Mouse wheel adjusts volume while watching a film.
  surface.addEventListener('wheel', e => {
    if (!wheelVolume || ui.dead || !e.deltaY || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    e.stopPropagation()
    if (wheel * e.deltaY < 0) wheel = 0
    wheel += e.deltaY * (e.deltaMode ? 40 : 1)
    if (Math.abs(wheel) >= 40) {
      send(EV.key, 0, wheel < 0 ? moves.ArrowUp : moves.ArrowDown)
      wheel = 0
    }
  }, { capture: true, passive: false })
  // Boxes keep their keys to themselves. These two belong to the app.
  for (const box of [access, document.getElementById('access-overlay')]) {
    box?.addEventListener('keydown', e => {
      if (ui.dead || e.target.tagName !== 'INPUT' || e.isComposing) return
      if (e.key === 'Enter') { e.preventDefault(); send(EV.key, 0, 13) } else if (e.key === 'Escape') { e.preventDefault(); send(EV.key, 0, 27) }
    })
  }
} catch (err) {
  // Firefox ends what is still loading when someone goes to another page, before this one is told.
  await new Promise(done => setTimeout(done, 300))
  addEventListener('pageshow', e => { if (e.persisted) location.reload() })
  const e = document.createElement('p')
  e.id = 'error'; e.setAttribute('role', 'alert'); e.textContent = `Peebee could not start: ${err.message}`
  document.body.append(e)
  throw err
}
