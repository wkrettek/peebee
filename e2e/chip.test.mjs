// The check of the graphics chip, with a false driver, because no test has a real chip: e2e/run.sh chip
// It says nothing about how a real one does. That is what the check itself is for.
import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url)), build = join(root, 'build'), driver = join(build, 'false_drv_video.so'); let films
const KINDS = ['H.264 1080p', 'H.264 1080i, as on television', 'HEVC 1080p', 'HEVC 4K, 10 bits', 'VP9 1080p', 'AV1 1080p, 10 bits']
/// What it says of each film, by its name, and the last line, with the driver in this mood. Without one there is no chip.
const check = (mood, { folder = films, patience = 700 } = {}) => {
  const env = { PATH: process.env.PATH, PEEBEE_CHIP_PATIENCE: `${patience}`, ...mood ? { LD_PRELOAD: driver, LIBVA_DRIVERS_PATH: build, LIBVA_DRIVER_NAME: 'false', FALSE_RAW: films, FALSE_CHIP: mood } : {} }
  const begun = performance.now(), r = spawnSync(join(build, 'peebee-chip'), [folder, '/dev/null'], { env, encoding: 'utf8', timeout: 30000 }), chip = {}, processor = {}; let film
  for (const l of r.stdout.split('\n')) { if (KINDS.includes(l)) film = l; else if (/^ {2}chip/.test(l)) chip[film] = l.slice(12); else if (/^ {2}processor/.test(l)) processor[film] = l.slice(12) }
  return { code: r.status, out: r.stdout, err: r.stderr, chip: KINDS.map(k => chip[k]), processor: KINDS.map(k => processor[k]), last: r.stdout.trim().split('\n').at(-1), took: performance.now() - begun }
}
const every = (list, how) => list.forEach((l, i) => assert.match(l ?? '', how, KINDS[i]))

describe('the check of the graphics chip', { concurrency: false }, () => {
  before(() => { films = mkdtempSync(join(tmpdir(), 'chip-')); execFileSync('node', [join(root, 'clients/film/chip/films.mjs'), films, '--small']) })
  after(() => rmSync(films, { recursive: true, force: true }))
  test('APP-3500 a chip that does everything right, and none', () => {
    const r = check('right'); every(r.chip, /all right$/); every(r.processor.slice(0, 5), /all right$/); assert.equal(r.processor[5], 'not tried'); assert.deepEqual([r.code, r.last, r.err], [0, 'Chip 1: 6 of 6 kinds of film right', ''])
    const none = check(null); assert.equal(none.code, 1); assert.match(none.out, /^No chip that can be used for films was found\.$/m); every(none.processor.slice(0, 5), /all right$/); assert.ok(none.chip.every(l => l === undefined))
    // It is meant to be sent to others.
    for (const { out } of [r, none]) assert.doesNotMatch(out, new RegExp(`${films}|/home|/root|/dev|/tmp|${process.env.USER || 'no user'}|${execFileSync('hostname', { encoding: 'utf8' }).trim()}`))
  })
  test('APP-3501 a driver that lies is found out', () => {
    // One dot in one picture of 72, by the least that there is.
    const lie = check('lie:30'); every(lie.chip, /WRONG: 1 of 75$/); const swap = check('swap:47'); every(swap.chip, /WRONG: 2 of 75$/)
    for (const r of [lie, swap]) { assert.equal(r.code, 1); assert.match(r.last, /0 of 6 kinds of film right, and some wrong or broken\. Peebee wouldn't use it$/); every(r.processor.slice(0, 5), /all right$/) }
  })
  test('APP-3502 a driver that fails, crashes or hangs, at the start and in the middle', () => {
    for (const [mood, says] of [['nostart', /^Chip 1: can't be used, the driver doesn't start: .*HW busy now/m], ['crashstart', /^Chip 1: can't be used, it crashes$/m], ['hangstart', /^Chip 1: can't be used, it hangs$/m]]) { const r = check(mood); assert.match(r.out, says); assert.equal(r.code, 1); every(r.processor.slice(0, 5), /all right$/) }
    for (const mood of ['nothing', 'notake']) { const r = check(mood); every(r.chip, /^can't: /); assert.deepEqual([r.code, r.last], [1, 'Chip 1: 0 of 6 kinds of film right, it can\'t decode any']) }
    for (const [mood, says] of [['fail:0', /^(can't|BROKEN): /], ['fail:20', /^BROKEN: it stops in the middle.*, after \d+ pictures$/], ['unfetched:20', /^BROKEN: the picture can't be fetched from the chip.*, after 20 pictures$/], ['crash:20', /^BROKEN: it crashes$/], ['exit:20', /^BROKEN: it ends without a word$/]]) { const r = check(mood); every(r.chip, says); assert.equal(r.code, 1, mood); every(r.processor.slice(0, 5), /all right$/) }
    // It isn't asked again, because that may take the whole screen along.
    const hung = check('hang:20'); assert.equal(hung.chip[0], 'BROKEN: it hangs'); every(hung.chip.slice(1), /^not tried, because it hung$/); every(hung.processor.slice(0, 5), /all right$/); assert.equal(hung.code, 1); assert.ok(hung.took < 6000, `${hung.took} ms`)
  })
  test('APP-3503 films that are missing or damaged', () => {
    const at = join(films, 'some'); mkdirSync(at); assert.equal(check('right', { folder: at }).code, 2); copyFileSync(join(films, 'films.txt'), join(at, 'films.txt')); const none = check('right', { folder: at }); every(none.chip, /^BROKEN: a film is missing$/); assert.equal(none.code, 1)
    for (const f of ['a.mp4', 'b.mkv', 'c.mkv', 'd.mkv', 'e.mkv', 'f.mkv']) { copyFileSync(join(films, f), join(at, f)); truncateSync(join(at, f), 20000) }
    const cut = check('right', { folder: at }); assert.ok(cut.chip.every(l => !/all right/.test(l)), cut.out); assert.equal(cut.code, 1)
    truncateSync(join(at, 'films.txt'), readFileSync(join(at, 'films.txt')).length - 40); assert.doesNotMatch(check('right', { folder: at }).out, /AV1/)
  })
  test('APP-3504 trouble at any moment', () => {
    const seed = +(process.env.SEED ?? Date.now() % 1e9); let n = seed; const below = m => { n = Math.imul(n ^ n >>> 15, 0x2c1b3c6d) + 0x6d2b79f5 | 0; return (n >>> 0) % m }; console.log(`APP-3504 seed ${seed}`)
    for (let i = 0; i < 12; i++) { const mood = `${['lie', 'swap', 'fail', 'unfetched', 'crash', 'exit'][below(6)]}:${1 + below(71)}`, r = check(mood); assert.equal(r.code, 1, `seed ${seed}, ${mood}: ${r.out}`); assert.ok(r.chip.every(l => l && !/all right/.test(l)), `seed ${seed}, ${mood}: ${r.out}`); every(r.processor.slice(0, 5), /all right$/) }
  })
})
