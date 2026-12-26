// jellyfin-mpv-shim, a player for the computer that other apps steer, on a screen that nobody sees.
//   python3 -m venv /tmp/shim && /tmp/shim/bin/pip install jellyfin-mpv-shim==3.3.0
//   SHIM=/tmp/shim/bin/jellyfin-mpv-shim node e2e/apps/shim.mjs        needs mpv's library and Xvfb
import { spawn } from 'node:child_process'
import { createWriteStream, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDoor } from './door.mjs'
import { readyServer, USER, PASS, sleep, until } from '../lib.mjs'

const { server, admin: api } = await readyServer(), calls = [], home = mkdtempSync(join(tmpdir(), 'shim-')), at = join(tmpdir(), `shim-${process.env.TARGET ?? 'peebee'}.log`)
let step = 'start', id, bad = 0
const url = await openDoor(server.url, home, c => { c.step = step; calls.push(c) })
writeFileSync(join(home, 'mpv.conf'), 'ao=null\nvo=x11\n')
const screen = spawn('Xvfb', [':91', '-screen', '0', '1280x720x24'], { stdio: 'ignore' }), log = createWriteStream(at)
await sleep(800)
const app = spawn(process.env.SHIM ?? 'jellyfin-mpv-shim', ['--config', home, '--no-gui', '--debug', 'add', '--server', url, '--username', USER, '--password', PASS], { env: { ...process.env, DISPLAY: ':91', HOME: home, XDG_RUNTIME_DIR: home }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
app.stdout.pipe(log); app.stderr.pipe(log)

const part = async (name, fn) => { step = name; try { console.log(`ok    ${name}${(w => w ? `: ${w}` : '')(await fn())}`) } catch (e) { bad++; console.log(`FAIL  ${name}: ${e.message.split('\n')[0].slice(0, 200)}`) } }
const me = async () => (await api.get('/Sessions')).json.find(s => /mpv/i.test(s.Client) && s.SupportsRemoteControl), state = async () => (await me()).PlayState, place = async () => (await state()).PositionTicks / 1e7
const plays = async i => (await me())?.NowPlayingItem?.Id === i, start = (ids, more = '') => api.post(`/Sessions/${id}/Playing?playCommand=PlayNow&itemIds=${ids}${more}`)
const press = (what, more = '') => api.post(`/Sessions/${id}/Playing/${what}${more}`), tell = (Name, Arguments) => api.post(`/Sessions/${id}/Command`, { Name, Arguments })
const film = await api.movie('Long Drift'), [one, two] = await api.episodes()

await part('sign in, and be there to be steered', async () => { await until('the session', me, 30000); const s = await me(); id = s.Id; return `${s.Client} ${s.ApplicationVersion}, ${s.SupportedCommands.length} commands` })
await part('play', async () => { await start(film.Id); await until('the film', () => plays(film.Id), 20000); return (await state()).PlayMethod })
await part('jump', async () => { await press('Seek', '?seekPositionTicks=2000000000'); await until('200 s', async () => { const s = await place(); return s >= 199 && s < 215 }, 15000) })
await part('pause and go on', async () => { for (const [what, is] of [['Pause', true], ['Unpause', false], ['PlayPause', true], ['PlayPause', false]]) { await press(what); await until(what, async () => (await state()).IsPaused === is, 10000) } })
await part('loudness', async () => { await tell('SetVolume', { Volume: '40' }); await until('40', async () => (await state()).VolumeLevel === 40, 10000) })
await part('stop, and the place is kept', async () => { await press('Stop'); await until('the end', async () => !(await me()).NowPlayingItem, 15000); const s = (await api.state(film.Id)).PlaybackPositionTicks / 1e7; if (s < 199) throw Error(`${s} s`) })
await part('two episodes, forth and back', async () => { await start(`${one.Id},${two.Id}`); await until('the first', () => plays(one.Id), 20000); await sleep(1500); await press('NextTrack'); await until('the second', () => plays(two.Id), 20000); await press('PreviousTrack'); await until('the first again', () => plays(one.Id), 20000) })
await part('the next by itself, and watched', async () => { await sleep(1500); await press('Seek', `?seekPositionTicks=${(await api.item(one.Id)).RunTimeTicks - 3e7}`); await until('the second', () => plays(two.Id), 30000); await until('the mark', async () => (await api.state(one.Id)).Played, 8000) })
await part('the server restarts', async () => { await server.restart(); await until('its session', me, 60000); id = (await me()).Id; await start(film.Id, '&startPositionTicks=1000000000'); await until('the film', () => plays(film.Id), 25000); await until('100 s', async () => { const s = await place(); return s >= 99 && s < 140 }, 10000) })

const failed = new Map(); for (const c of calls) if (!(c.status > 0 && c.status < 400)) { const k = `${c.status} ${c.method} ${c.url.split('?')[0].replace(/[0-9a-f]{32}|[0-9a-f-]{36}/g, 'ID')}  (${c.step})`; failed.set(k, (failed.get(k) ?? 0) + 1) }
console.log(`\n${calls.length} calls. Those that failed:`); for (const [k, n] of failed) console.log(`${k}  x${n}`)
console.log(`What the player said is in ${at}`)
try { process.kill(-app.pid, 'SIGKILL') } catch { /* It has ended. */ }
screen.kill(); await server.close(); rmSync(home, { recursive: true, force: true }); process.exit(bad ? 1 : 0)
