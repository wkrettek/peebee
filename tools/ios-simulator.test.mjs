// Exercise real kernel locks across processes without booting a simulator.
import { strict as assert } from 'node:assert'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('worktrees share reservations and recover after a killed runner', { skip: process.platform !== 'darwin', timeout: 60000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'peebee-pool-'))
  const pool = join(home, '.peebee/simulators')
  const children = new Set()
  t.after(() => {
    for (const child of children) child.kill()
    rmSync(home, { recursive: true, force: true })
  })
  const script = (path, body) => writeFileSync(join(home, path), '#!/bin/sh\n' + body, { mode: 0o755 })
  script('xcodebuild', 'exit 0')
  script('xcrun', `
case "$2 $3" in
  'list runtimes') echo '{"runtimes":[{"identifier":"test.iOS-17","isAvailable":true,"supportedDeviceTypes":[{"name":"iPhone","productFamily":"iPhone","identifier":"test"}]}]}' ;;
  'list devices') echo '{"devices":{"ios":[{"deviceTypeIdentifier":"test","name":"Peebee tests 1 - iPhone","udid":"personal"},{"deviceTypeIdentifier":"test","name":"Peebee tests 1 - iPhone","udid":"owned-1"}]}}' ;;
  'create '*) echo "owned-$(echo "$3" | cut -d' ' -f3)" ;;
  'keychain '*) echo "$3" >> "$HOME/resets" ;;
esac`)
  const runner = new URL('../e2e/ios-simulator.mjs', import.meta.url)
  function start(dir, ...args) {
    mkdirSync(join(home, dir, 'clients/ios'), { recursive: true })
    script(dir + '/clients/build.sh', 'test "$1" = ios-sim')
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { prepare } from '${runner}'
      console.log = text => { if (text.startsWith('Waiting')) process.send('waiting') }
      const { phone } = await prepare(process.cwd(), [], ${JSON.stringify(args)})
      process.send(phone)
      process.on('message', () => process.exit())
    `], { cwd: join(home, dir), stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { HOME: home, PATH: home + ':/usr/bin:/bin', PEEBEE: 'stub' } })
    children.add(child)
    return { next: async () => (await once(child, 'message'))[0], stop: async () => {
      child.kill('SIGKILL')
      await once(child, 'exit')
      children.delete(child)
    } }
  }
  const locked = path => spawnSync('/usr/bin/lockf', ['-kst', '0', path, '/usr/bin/true']).status === 75
  const first = start('a')
  assert.equal(await first.next(), 'owned-1')
  assert.ok(locked(join(home, 'a/build/ios.lock')))
  assert.ok(!locked(join(pool, 'prepare')))
  const second = start('b')
  assert.equal(await second.next(), 'owned-2')
  const next = start('c')
  assert.equal(await next.next(), 'waiting')
  await second.stop()
  assert.equal(await next.next(), 'owned-2')
  await next.stop()
  await first.stop()
  const solo = start('b', '--exclusive')
  assert.equal(await solo.next(), 'owned-1')
  assert.ok(locked(join(pool, 'prepare')))
  assert.ok(locked(join(pool, 'slot-2')))
  await solo.stop()
  assert.ok(!locked(join(pool, 'prepare')))
  assert.deepEqual(readFileSync(join(home, 'resets'), 'utf8').trim().split('\n'), ['owned-1', 'owned-2', 'owned-2', 'owned-1'])
})
