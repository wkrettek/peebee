// Local runs share the simulator pool across worktrees. CI supplies its own device.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const pool = join(homedir(), '.peebee', 'simulators')
const locks = []
// Inherit the locks so an interrupted parent cannot release a device mid-command.
export async function run(cmd, args, { cwd, env, capture = false, fd, signal, tryLock = false } = {}) {
  const child = spawn(cmd, args, { cwd, env, signal, stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit', ...(fd == null ? locks : [fd])] })
  let output = ''
  if (capture) child.stdout.on('data', data => { output += data })
  const stop = () => child.kill()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    const [code, killed] = await once(child, 'close')
    if (tryLock && code === 75) return false
    if (code !== 0) throw Error(`${cmd} ${args[0]} failed (${killed ?? code})`)
    return capture ? output.trim() : true
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
  }
}

// NOTE: macOS lockf spins when waiting on an inherited descriptor. flock sleeps
// in the kernel and keeps the reservation until the last copy of the fd closes.
function flock(fd, tryLock, signal) {
  const script = `
    open(my $file, ">&=3") or die $!;
    flock($file, LOCK_EX | ($ARGV[0] ? LOCK_NB : 0)) or exit($!{EWOULDBLOCK} ? 75 : 1);
  `
  return run('/usr/bin/perl', ['-MFcntl=:flock', '-e', script, tryLock ? '1' : '0'], { fd, signal, tryLock })
}

async function lock(path, tryLock = false) {
  const fd = openSync(path, 'a')
  if (!await flock(fd, tryLock)) {
    closeSync(fd)
    return
  }
  locks.push(fd)
  return fd
}

async function reserve(limit, exclusive) {
  const slot = i => join(pool, `slot-${i}`)
  if (exclusive) {
    for (const name of readdirSync(pool)) {
      if (/^slot-\d+$/.test(name)) await lock(join(pool, name))
    }
    return 1
  }
  for (let i = 1; i <= limit; i++) if (await lock(slot(i), true)) return i
  // All busy. Wait for the first release, even if the first slot has a long test.
  console.log('Waiting for a free simulator')
  const waiting = new AbortController()
  const files = Array.from({ length: limit }, (_, i) => openSync(slot(i + 1), 'a'))
  try {
    const index = await Promise.race(files.map((fd, i) =>
      flock(fd, false, waiting.signal).then(() => i)))
    locks.push(files.splice(index, 1)[0])
    return index + 1
  } finally {
    waiting.abort()
    files.forEach(closeSync)
  }
}

const sim = (...args) => run('xcrun', ['simctl', ...args], { capture: true })

async function phoneFor(slot, device) {
  const { runtimes } = JSON.parse(await sim('list', 'runtimes', '-j'))
  const models = runtimes.filter(r => r.isAvailable && r.identifier.includes('.iOS-'))
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))
    .flatMap(r => r.supportedDeviceTypes)
  const model = models.find(m => m.productFamily === 'iPhone' && (!device || m.name === device))
  if (!model) throw Error(`No installed iOS runtime supports ${device ?? 'an iPhone'}`)
  const prefix = `Peebee tests ${slot} - `, name = prefix + model.name
  const record = join(pool, `${slot}-${model.identifier}`)
  // Never reset a user's simulator, even if it has the same name.
  const { devices } = JSON.parse(await sim('list', 'devices', 'available', '-j'))
  for (const d of Object.values(devices).flat()) {
    if (!d.name.startsWith(prefix)) continue
    const saved = join(pool, `${slot}-${d.deviceTypeIdentifier}`)
    if (!existsSync(saved) || readFileSync(saved, 'utf8') !== d.udid) continue
    if (d.name === name && saved === record) return d.udid
    if (d.state === 'Booted') await sim('shutdown', d.udid)
  }
  const phone = await sim('create', name, model.identifier)
  writeFileSync(record, phone)
  return phone
}

export async function prepare(root, project, args) {
  const { values: { device, only, exclusive } } = parseArgs({ args, options: {
    device: { type: 'string' }, only: { type: 'string' }, exclusive: { type: 'boolean' }
  } })
  if (only === '' || device === '') throw Error('Expected a test or device name')
  const limit = Number(process.env.PEEBEE_IOS_WORKERS ?? 2)
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('PEEBEE_IOS_WORKERS must be a positive integer')
  mkdirSync(pool, { recursive: true })
  const build = join(root, 'build')
  mkdirSync(build, { recursive: true })
  await lock(join(build, 'ios.lock'))
  const gate = await lock(join(pool, 'prepare'))
  const slot = await reserve(limit, exclusive)
  const phone = await phoneFor(slot, device)
  console.log(`Peebee simulator ${slot}: ${phone}`)
  if (!process.env.PEEBEE) {
    await run('blood', ['pkg', 'fetch'], { cwd: root })
    await run('blood', ['build', 'peebee.main', '--dev', '-o', 'build/peebee'], { cwd: root })
  }
  await run('clients/build.sh', ['ios-sim'], { cwd: root })
  await run('xcodebuild', ['build-for-testing', '-jobs', '2', ...project, '-destination', 'generic/platform=iOS Simulator'], { cwd: join(root, 'clients/ios') })
  await sim('bootstatus', phone, '-b')
  if ((await sim('listapps', phone)).includes('"org.peebee.app"')) await sim('uninstall', phone, 'org.peebee.app')
  await sim('keychain', phone, 'reset')
  if (!exclusive) {
    locks.splice(locks.indexOf(gate), 1)
    closeSync(gate)
  }
  return { phone, only }
}
