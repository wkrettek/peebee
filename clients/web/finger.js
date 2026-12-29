// Scrolls lists with a finger. The browser host only knows the wheel, so a finger that moves becomes one.
// The page can't scroll by itself, because the lists are drawn on a canvas.
const FAR = 10 // How far a finger may stray and still be a tap.
const FADE = 325 // How long a glide lasts: after this many ms it has a third of its speed left.
const SLOW = 0.03 // Dots a ms. Slower than this it stands still.

/// Follows fingers on `surface` while `scrolls()` says that there may be a list. `at()` is how far it is scrolled.
/// While `small()` says that it is a menu or a dialog, it follows a finger that leaves it.
export function finger(surface, scrolls, at, onBar, small) {
  let down = null // The finger: { id, x, y, from, moves, going }.
  let glide = 0
  const wheel = (on, dx, dy) => surface.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: on.x, clientY: on.y, deltaX: dx, deltaY: dy }))
  const halt = () => { cancelAnimationFrame(glide); glide = 0 }
  // Before the host, which would take a moving finger for a drag and a lifted one for a press.
  const listen = (type, fn) => addEventListener(type, fn, { capture: true })
  listen('pointerdown', e => {
    const gliding = glide
    halt()
    if (e.pointerType === 'mouse' || !e.isPrimary || !surface.contains(e.target) || e.target.tagName === 'INPUT' || !scrolls() || onBar(e.clientX, e.clientY)) return
    // A short flick can have just one move. Count the starting point towards its speed.
    const x = e.clientX, y = e.clientY
    down = { id: e.pointerId, x, y, from: { x, y }, moves: [{ t: e.timeStamp, x, y }], going: false }
    // It only stops the list.
    if (gliding) { e.stopPropagation(); e.preventDefault() }
  })
  listen('pointermove', e => {
    if (e.pointerId !== down?.id) return
    if (!scrolls()) { down = null; return }
    const x = e.clientX, y = e.clientY
    if (!down.going) {
      if (Math.hypot(x - down.x, y - down.y) < FAR) return
      down.going = true
      // So what is under it isn't pressed when it lets go.
      surface.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: true }))
    }
    e.stopPropagation()
    down.moves.push({ t: e.timeStamp, x, y })
    while (down.moves.length > 2 && e.timeStamp - down.moves[1].t >= 100) down.moves.shift()
    wheel(small() ? down.from : { x, y }, down.x - x, down.y - y)
    Object.assign(down, { x, y })
  })
  listen('pointerup', e => {
    if (e.pointerId !== down?.id) return
    const { going, moves, x, y, from: origin } = down
    down = null
    if (!going) return
    // Its speed over the last tenth of a second. A finger that rested before lifting has none.
    const first = moves.findIndex(m => e.timeStamp - m.t < 100)
    if (first < 0) return
    // If only the last move falls in that time, measure it from the point it came from.
    const from = moves[Math.min(first, moves.length - 2)], time = e.timeStamp - from.t
    if (time <= 0) return
    let vx = (from.x - x) / time, vy = (from.y - y) / time, last = performance.now()
    if (Math.hypot(vx, vy) <= SLOW) return
    const target = small() ? origin : { x, y }
    const step = now => {
      const by = Math.min(now - last, 50)
      // The first frame can come at once. Even at SLOW, 2 ms is enough for the wheel
      // to register a move in sixteenths of a dot, so rounding can't look like the end.
      if (by < 2) { glide = requestAnimationFrame(step); return }
      const fade = Math.exp(-by / FADE)
      last = now
      const was = at()
      wheel(target, vx * by, vy * by)
      vx *= fade; vy *= fade
      // At the end of the list it is over, or the next tap would only stop what nobody sees.
      glide = Math.hypot(vx, vy) > SLOW && scrolls() && at() !== was ? requestAnimationFrame(step) : 0
    }
    glide = requestAnimationFrame(step)
  })
  // Ours above comes from the page itself, not from the browser.
  listen('pointercancel', e => { if (e.isTrusted && e.pointerId === down?.id) down = null })
  listen('keydown', halt)
  listen('wheel', e => { if (e.isTrusted) halt() })
}
