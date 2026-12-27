// A line between an app and its server that is bad on purpose: slow, stalling, cut, or gone for some seconds. Now and then
// the app's computer sleeps for a while, or the server starts again. For hasty.mjs and shows.mjs.
import { execFileSync } from 'node:child_process'
import net from 'node:net'
import { sleep } from '../lib.mjs'

/// `app` gives the app, `below` and `pick` are the fuzzer's own chance, and `did` is what it wrote down.
export async function badLine({ server, app, below, pick, did }) {
  const pairs = new Set(), troubles = {}; let how = '', sockets = 0
  const line = net.createServer(a => {
    if (how === 'away') return a.destroy()
    const b = net.connect(+new URL(server.url).port, '127.0.0.1'), end = () => { pairs.delete(end); a.destroy(); b.destroy() }; pairs.add(end)
    for (const s of [a, b]) { s.on('error', end); s.on('close', end) }
    const later = []; let flowing = Promise.resolve()
    let first = true; a.on('data', d => { if (first) { first = false; if (d.includes('peebee.1')) sockets++ } if (how !== 'stalls') b.write(d); else later.push(() => b.write(d)) })
    // About 300 KB a second for each connection, or nothing at all until it is good again.
    b.on('data', d => { b.pause(); flowing = flowing.then(async () => { while (how === 'stalls' && pairs.has(end)) await sleep(50); if (how === 'slow') await sleep(d.length / 300); if (!a.destroyed && !a.write(d)) await new Promise(r => { a.once('drain', r); a.once('close', r) }); b.resume() }) }) // sleep: a line
    const push = setInterval(() => { if (how !== 'stalls') while (later.length) later.shift()() }, 50); a.on('close', () => clearInterval(push))
  })
  await new Promise(r => line.listen(0, '127.0.0.1', r)); const cut = () => { for (const end of [...pairs]) end() }
  /// The app and its helper stand still, and wake with connections that nobody answers any more.
  const nap = async () => {
    const top = app().proc.pid, kids = (() => { try { return execFileSync('pgrep', ['-P', `${top}`], { encoding: 'utf8' }).trim().split('\n').map(Number) } catch { return [] } })(), tell = s => { for (const p of [top, ...kids]) try { process.kill(p, s) } catch {} }
    tell('SIGSTOP'); cut(); await sleep(3000 + below(9000)); tell('SIGCONT'); await sleep(300) // sleep: a computer does
  }
  const restart = async () => { await server.stop(); cut(); await sleep(below(4000)); await server.start() } // sleep: an update
  return {
    url: `http://127.0.0.1:${line.address().port}`, troubles,
    async trouble() {
      const what = pick(['', 'slow', 'stalls', 'cut', 'away', 'slow', 'stalls', 'cut', 'away', 'nap', 'restart']); how = ''; if (!what) return
      troubles[what] = (troubles[what] ?? 0) + 1; did.push(`(line: ${what})`)
      if (what === 'nap') await nap(); else if (what === 'restart') await restart(); else if (what !== 'cut') how = what
      if (what === 'cut' || what === 'away') cut()
    },
    good() { if (how) did.push('(line: good)'); how = '' },
    said: () => Object.entries(troubles).map(([k, n]) => `${k} ${n}`).join(', ') + (sockets ? `, ${sockets} sockets of ours` : ''),
    close() { line.close(); cut() },
  }
}
