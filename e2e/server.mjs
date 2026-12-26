// Starts and stops the server under test. TARGET picks which one; tests don't otherwise know.
import { createSocket } from 'node:dgram'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
export const TARGET = process.env.TARGET ?? 'peebee'
if (!['jellyfin', 'peebee'].includes(TARGET)) throw Error(`TARGET must be jellyfin or peebee, not ${TARGET}`)
export const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)) }) })

// Asks who is there, as apps do that look for servers. Gives the answers that came within `ms`.
export const lookFor = (what = 'who is JellyfinServer?', { to = '127.0.0.1', from, ms = 400 } = {}) => new Promise((done, no) => {
  const s = createSocket('udp4'), got = []; s.on('message', m => got.push(JSON.parse(m))).on('error', no)
  s.bind(0, from, () => { s.setBroadcast(true); s.send(what, 7359, to, e => e && no(e)); setTimeout(() => { s.close(); done(got) }, ms) })
})

export class Server {
  /// `env` is more of its environment.
  static async fresh({ env = {} } = {}) {
    const s = Object.assign(new Server(), { env })
    s.dir = mkdtempSync(join(tmpdir(), `${TARGET}-`))
    s.port = await freePort()
    s.url = `http://127.0.0.1:${s.port}`
    await s.start()
    return s
  }
  command() {
    if (TARGET === 'peebee') {
      const bin = process.env.PEEBEE ?? join(root, 'build/peebee')
      if (!existsSync(bin)) throw Error(`no server at ${bin}: build it first, or set PEEBEE`)
      this.transcodes = join(this.dir, 'transcodes')
      return [bin, ['--data', this.dir, '--port', `${this.port}`, '--web', process.env.PEEBEE_WEB ?? join(root, 'build/web'), ...this.public ? ['--public'] : []], this.env ?? {}]
    }
    const bin = process.env.JELLYFIN
    if (!bin) throw Error('set JELLYFIN to the path of the jellyfin program')
    this.transcodes = join(this.dir, 'cache/transcodes')
    // Jellyfin can serve our web client too, so the clients don't have to wait for our server.
    const web = process.env.PEEBEE_WEB ?? join(root, 'build/web')
    const at = n => { const d = join(this.dir, n); mkdirSync(d, { recursive: true }); return d }
    return [bin, ['--datadir', at('data'), '--cachedir', at('cache'), '--configdir', at('config'), '--logdir', at('log'),
      ...(existsSync(web) ? ['--webdir', web] : []), ...(process.env.JELLYFIN_FFMPEG ? ['--ffmpeg', process.env.JELLYFIN_FFMPEG] : [])],
      { JELLYFIN_kestrel__socket: 'false', ASPNETCORE_URLS: this.public ? `http://0.0.0.0:${this.port}` : this.url, ...this.public ? {} : { JELLYFIN_PublishedServerUrl: this.url } }]
  }
  async start() {
    const [bin, args, env] = this.command(), [first, ...rest] = [...this.under ?? [], bin, ...args]
    if (TARGET === 'jellyfin') {
      const { writeFileSync } = await import('node:fs')
      const f = join(this.dir, 'config/network.xml')
      if (!existsSync(f)) writeFileSync(f, `<?xml version="1.0"?><NetworkConfiguration><InternalHttpPort>${this.port}</InternalHttpPort><PublicHttpPort>${this.port}</PublicHttpPort><AutoDiscovery>${!!this.public}</AutoDiscovery></NetworkConfiguration>`)
    }
    this.log = ''
    this.proc = spawn(first, rest, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const p of [this.proc.stdout, this.proc.stderr]) p.on('data', d => { this.log = (this.log + d).slice(-20000) })
    let gone = null
    this.proc.on('exit', (code, signal) => { gone = `${code ?? signal}` })
    this.exited = new Promise(r => this.proc.on('exit', r))
    for (let i = 0; i < 240; i++) {
      if (gone !== null) throw Error(`the server exited (${gone}) while starting:\n${this.log}`)
      const r = await fetch(`${this.url}/System/Info/Public`).catch(() => null)
      if (r?.status === 200 && (await r.json().catch(() => null))?.Id) return
      await new Promise(r => setTimeout(r, 250))
    }
    throw Error(`the server did not answer within 60 s:\n${this.log}`)
  }
  async stop() {
    this.proc.kill('SIGTERM')
    const timer = setTimeout(() => this.proc.kill('SIGKILL'), 15000)
    await this.exited
    clearTimeout(timer)
  }
  async restart() { await this.stop(); await this.start() }
  async close() { await this.stop(); rmSync(this.dir, { recursive: true, force: true }) }
  get running() { return this.proc.exitCode === null && this.proc.signalCode === null }
  segmentFiles() {
    // A stream that ends takes its folder away, perhaps between two looks. Then we look again.
    for (let n = 0; ; n++) try { return existsSync(this.transcodes) ? readdirSync(this.transcodes, { recursive: true }).filter(f => /\.(ts|mp4|m4s)$/.test(f)) : [] } catch (e) { if (e.code !== 'ENOENT' || n > 20) throw e }
  }
}
