// Copies the browser host that comes with Blood's `ui`, and opens it in the places we need.
// It is pinned to 0.0.22, so each edit must fit exactly once, or the build stops.
//   node adapt-ui.mjs FROM TO
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [from, to] = process.argv.slice(2)
for (const f of ['abi.js', 'trap.js']) copyFileSync(join(from, f), join(to, f))
function edit(file, edits) {
  let text = readFileSync(join(from, file), 'utf8')
  for (const [old, now] of edits) {
    if (text.split(old).length !== 2) throw Error(`${file}: expected this once: ${old}`)
    text = text.replace(old, () => now)
  }
  writeFileSync(join(to, file), text)
}
// A frame can come between moving the caret and the browser's selectionchange.
// Leave the browser's selection alone if the app has no change for this box.
edit('editor.js', [
  ['    applySync(c.value, focused, nextRev, nextAnchor, nextCaret, true)',
   `    if (focused && b === document.activeElement && b.value === current && c.value === current &&
        nextRev === rev && nextAnchor === anchor && nextCaret === caret) return
    applySync(c.value, focused, nextRev, nextAnchor, nextCaret, true)`],
])
// Our own exports need the instance and the window's handle.
edit('window.js', [
  // The page has the app compiled already.
  ['const { module, instance: { exports: e } } = await WebAssembly.instantiate(bytes, {})', 'const module = bytes, { exports: e } = await WebAssembly.instantiate(module, {})'],
  ['  return {\n    get dead() { return dead },', '  return {\n    exports: e, handle,\n    get dead() { return dead },'],
])
edit('host.js', [
  ["    load('surface.wasm').then(r => r.arrayBuffer()),\n", '    globalThis.app,\n'],
  // We start it ourselves, and hear about every frame.
  ["if (typeof document !== 'undefined' && document.getElementById('surface')) {\n  start().catch(fail)\n}", ''],
  ['      sync(frame, type === ev.down)\n', '      sync(frame, type === ev.down)\n      opts.onFrame?.(frame)\n'],
  ['    teardown.announce = announcer.announce\n', '    Object.assign(teardown, { announce: announcer.announce, send, ui })\n'],
])
// Our own letters, which the page has loaded before the first frame.
edit('render.js', ['400', '500', '600', '700', '300'].map(w => [`'${w} {s}px system-ui,sans-serif'`, `'${w} {s}px Figtree,system-ui,sans-serif'`]))
