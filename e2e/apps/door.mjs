// A web client in front of a server that doesn't come with it: the files from one place, the calls to another.
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }
/// Gives its address. `note` gets each call as it comes, and its `status` and `body` are filled in later.
export async function openDoor(server, files, note = () => {}) {
  const to = new URL(server), door = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0])
    if (path === '/' || path.startsWith('/web')) {
      const f = join(files, normalize(path.replace(/^\/(web)?\/?/, '/') || '/')), at = f.endsWith('/') ? `${f}index.html` : f
      // A few calls start with /web too.
      if (existsSync(at)) { res.writeHead(200, { 'content-type': TYPES[extname(at)] ?? 'application/octet-stream' }); return res.end(readFileSync(at)) }
    }
    const call = { method: req.method, url: req.url, status: 0, body: '' }; note(call)
    req.on('data', d => { if (call.body.length < 4000) call.body += d })
    const up = request({ host: to.hostname, port: to.port, method: req.method, path: req.url, headers: req.headers }, r => { call.status = r.statusCode; res.writeHead(r.statusCode, r.headers); r.pipe(res) })
    up.on('error', () => res.destroy()); res.on('close', () => up.destroy()); req.pipe(up)
  })
  door.on('upgrade', (req, socket, head) => {
    const call = { method: 'SOCKET', url: req.url, status: 0, body: '' }; note(call)
    const up = connect(+to.port, to.hostname, () => { up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`); up.write(head); up.once('data', d => { call.status = +d.toString('latin1').split(' ')[1] }); up.pipe(socket); socket.pipe(up) })
    for (const s of [up, socket]) s.on('error', () => { up.destroy(); socket.destroy() })
  })
  await new Promise(r => door.listen(0, '127.0.0.1', r)); door.unref()
  return `http://127.0.0.1:${door.address().port}`
}
