// Copies the browser host that comes with Blood's `ui`, and opens it in the four places we need.
// It is pinned to 0.0.22, so each edit must fit exactly once, or the build stops.
//   node adapt-ui.mjs FROM TO
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [from, to] = process.argv.slice(2)
for (const f of ['abi.js', 'trap.js', 'render.js', 'editor.js']) copyFileSync(join(from, f), join(to, f))
function edit(file, edits) {
  let text = readFileSync(join(from, file), 'utf8')
  for (const [old, now] of edits) {
    if (text.split(old).length !== 2) throw Error(`${file}: expected this once: ${old}`)
    text = text.replace(old, () => now)
  }
  writeFileSync(join(to, file), text)
}
// Our own exports need the instance and the window's handle.
edit('window.js', [['  return {\n    get dead() { return dead },', '  return {\n    exports: e, handle,\n    get dead() { return dead },']])
edit('host.js', [
  // We start it ourselves, and hear about every frame.
  ["if (typeof document !== 'undefined' && document.getElementById('surface')) {\n  start().catch(fail)\n}", ''],
  ['      sync(frame, type === ev.down)\n', '      sync(frame, type === ev.down)\n      opts.onFrame?.(frame)\n'],
  ['    teardown.announce = announcer.announce\n', '    Object.assign(teardown, { announce: announcer.announce, send, ui })\n'],
])
