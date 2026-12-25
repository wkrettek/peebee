// Asks a server from an address at home and from one on the internet. This needs addresses that a computer
// doesn't have, so it runs in a network of its own: unshare -rn node e2e/found.mjs. Prints how many answers each got.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Server, lookFor } from './server.mjs'
const HOME = '192.168.7.5', AWAY = '203.0.113.5'
// The same as `ip link set lo up` and `ip addr add`, which not every computer has.
execFileSync('python3', ['-c', `
import fcntl, socket, struct
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
def up(name): fcntl.ioctl(s, 0x8914, struct.pack('16sH14x', name, 0x41))
up(b'lo')
for i, a in enumerate(['${HOME}', '${AWAY}']):
    name = b'lo:%d' % i
    fcntl.ioctl(s, 0x8916, struct.pack('16sHH4s8x', name, socket.AF_INET, 0, socket.inet_aton(a))); up(name)
`])
const s = new Server(); s.dir = mkdtempSync(join(tmpdir(), 'found-')); s.port = 8096; s.url = 'http://127.0.0.1:8096'; s.public = true
try {
  await s.start(); let home = []; for (let i = 0; i < 40 && !home.length; i++) home = await lookFor(undefined, { from: HOME, to: HOME })
  console.log(JSON.stringify({ home, away: await lookFor(undefined, { from: AWAY, to: AWAY }) }))
} finally { s.proc.kill('SIGTERM'); await s.exited; rmSync(s.dir, { recursive: true, force: true }) }
