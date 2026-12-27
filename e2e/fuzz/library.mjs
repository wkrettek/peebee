// Makes random libraries the way people really name their files, and compares what is listed.
//   e2e/run.sh libraries [--for SECONDS] [--seed N] names    the same library, scanned by Jellyfin and by Peebee
//   e2e/run.sh libraries [--for SECONDS] [--seed N] watch    changed at random while Peebee watches, then compared with a fresh scan
//   e2e/run.sh libraries [--for SECONDS] [--seed N] strange  letters of every kind, and bytes that are none, in every part of a name
// Every library is made of small cases, each with a habit's name. A find is shown once for each habit, with its files.
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Api, addLibrary, sleep } from '../lib.mjs'

const here = dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf(n); return i < 0 ? d : args.splice(i, 2)[1] }
const seconds = +flag('--for', 60), seed = +flag('--seed', Date.now() % 1e6), mode = args[0]
if (!['names', 'watch', 'strange'].includes(mode)) { console.error('say names, watch or strange'); process.exit(2) }
let r = seed >>> 0; const random = n => { r = (r + 0x6D2B79F5) >>> 0; let t = r; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) % n }, pick = a => a[random(a.length)], maybe = n => !random(n)
const root = mkdtempSync(join(tmpdir(), 'libraries-')), clip = join(root, 'clip.mkv')
execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=teal:s=64x36:r=24:d=1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', clip])

const WORDS = ['Amber', 'Harbour', 'Night', 'Glass', 'River', 'Paper', 'Winter', 'Signal', 'Orchard', 'Copper', 'Lantern', 'Meadow', 'Falcon', 'Quiet', 'Stone', 'Velvet', 'Echo', 'Salt'], ODD = ['Éclair', 'Ærø', 'Straße', 'Москва', '東京', 'القمر', 'Zoë', 'Ἀθῆναι', 'हिन्दी', '한강', '🎬 Reel', "Kelp's", 'Rock & Roll', 'What?', '100%', '#Tag', 'Mr. Fox', 'S.O.S', 'e\u0301te']
const EXT = ['mkv', 'mkv', 'mp4', 'avi', 'MKV', 'm4v', 'ts'], TAGS = ['1080p.BluRay.x264-GRP', '720p.WEB-DL.DD5.1.H264-NTb', '2160p.UHD.HDR.x265', 'DVDRip.XviD', 'EXTENDED.1080p', 'PROPER.HDTV.x264']
let used = 0
/// A title nobody else in this library has.
const title = () => { const w = [pick(maybe(4) ? ODD : WORDS), pick(WORDS)]; if (maybe(3)) w.push(pick(WORDS)); return `${w.join(' ')} ${'BCDFGHJKLMNP'[used++ % 12]}${used}q` }
const year = () => 1950 + random(75), two = n => `${n}`.padStart(2, '0'), dots = s => s.replace(/ /g, '.')

/// Each gives files, from its library's folder down.
const FILMS = {
  'as the guide says': (t, y, e) => [`${t} (${y})/${t} (${y}).${e}`],
  'no year': (t, y, e) => [`${t}/${t}.${e}`],
  'loose': (t, y, e) => [`${t} (${y}).${e}`],
  'loose, a release name': (t, y, e) => [`${dots(t)}.${y}.${pick(TAGS)}.${e}`],
  'a release name in a folder of its own': (t, y, e) => { const n = `${dots(t)}.${y}.${pick(TAGS)}`; return [`${n}/${n}.${e}`] },
  'a release name in a good folder': (t, y, e) => [`${t} (${y})/${dots(t).toLowerCase()}.${y}.${pick(TAGS)}.${e}`],
  'square brackets round the year': (t, y, e) => [`${t} [${y}]/${t} [${y}].${e}`],
  'tags in brackets after the year': (t, y, e) => [`${t} (${y}) [1080p] [YTS]/${t} (${y}) [1080p].${e}`],
  'an id in the folder': (t, y, e) => [`${t} (${y}) [imdbid-tt${1000000 + random(8999999)}]/${t} (${y}).${e}`],
  'versions': (t, y, e) => ['1080p', '2160p', "Director's Cut"].slice(0, 2 + random(2)).map(v => `${t} (${y})/${t} (${y}) - ${v}.${e}`),
  'versions in square brackets': (t, y, e) => ['1080p', '720p'].map(v => `${t} (${y})/${t} (${y}) [${v}].${e}`),
  'the same film in two formats': (t, y) => ['mkv', 'mp4'].map(e => `${t} (${y})/${t} (${y}).${e}`),
  'parts': (t, y, e) => { const w = pick(['cd', 'part', 'disc', 'dvd', 'pt']), s = pick([' ', '-', '.', ' - ']); return [1, 2].map(n => `${t} (${y})/${t} (${y})${s}${w}${n}.${e}`) },
  'extras by name': (t, y, e) => [`${t} (${y})/${t} (${y}).${e}`, `${t} (${y})/${pick([`${t}-trailer`, 'x-featurette', 'cut-deleted', 'someone-interview', 'sample'])}.${e}`],
  'extras in a folder': (t, y, e) => [`${t} (${y})/${t} (${y}).${e}`, `${t} (${y})/${pick(['Extras', 'Trailers', 'Featurettes', 'Behind The Scenes', 'deleted scenes', 'Interviews', 'Shorts'])}/thing.${e}`],
  'a box set': (t, y, e) => [0, 1].map(n => `${t} Collection/${t} ${n + 1} (${y + n})/${t} ${n + 1} (${y + n}).${e}`),
  'several in one folder': (t, y, e) => [0, 1, 2].map(n => `${t}/${WORDS[n]} ${t} (${y + n}).${e}`),
  'several without years in one folder': (t, y, e) => [0, 1].map(n => `${t}/${WORDS[n]} ${t}.${e}`),
  'a year in the title': (t, y, e) => [`${t} 2049 (${y})/${t} 2049 (${y}).${e}`],
  'a number for a title': (t, y, e) => [`${used} (${y})/${used} (${y}).${e}`],
  'a very long name': (t, y, e) => { const n = `${`${t} `.repeat(20).slice(0, 80)}x (${y})`; return [`${n}/${n}.${e}`] },
  'names that differ only in capitals': (t, y, e) => [t, t.toUpperCase()].map(n => `${n} (${y})/${n} (${y}).${e}`),
  'spaces where none belong': (t, y, e) => [`${t}  (${y}) /${t} (${y}) .${e}`],
  'underscores': (t, y, e) => [`${t.replace(/ /g, '_')}_(${y})/${t.replace(/ /g, '_')}_(${y}).${e}`],
  'a sequel inside the first film\'s folder': (t, y, e) => [`${t} (${y})/${t} (${y}).${e}`, `${t} (${y})/${t} 2 (${y + 2})/${t} 2 (${y + 2}).${e}`],
  'loose beside folders of films': (t, y, e) => { const n = maybe(2) ? '' : ` (${y})`; return [`${t}/${WORDS[0]} ${t}${n}.${e}`, `${t}/${WORDS[1]} ${t}${n}/${WORDS[1]} ${t}${n}.${e}`] },
  'hidden files beside it': (t, y, e) => [`${t} (${y})/${t} (${y}).${e}`, `${t} (${y})/._${t} (${y}).${e}`],
}
const SHOWS = {
  'as the guide says': (t, y, e) => [1, 2].flatMap(s => [1, 2].map(n => `${t} (${y})/Season ${two(s)}/${t} S${two(s)}E${two(n)}.${e}`)),
  'two episodes in one file': (t, y, e) => [`${t}/Season 01/${t} S01E01${pick(['-E02', 'E02', '-02', '-E03'])}.${e}`, `${t}/Season 01/${t} S01E04.${e}`],
  'dates': (t, y, e) => [1, 2].map(n => `${t}/Season ${y}/${t} ${y}${pick(['-', '.'])}03${'-'}${two(n)}.${e}`),
  'specials': (t, y, e) => [`${t}/Specials/${t} S00E01.${e}`, `${t}/Season 1/${t} S01E01.${e}`],
  'season 0': (t, y, e) => [`${t}/Season 00/${t} S00E03.${e}`, `${t}/Season 1/${t} S01E01.${e}`],
  'release names': (t, y, e) => [1, 2].map(n => `${dots(t)}/Season 1/${dots(t)}.S01E${two(n)}.Some.Name.${pick(TAGS)}.${e}`),
  'a release folder for each season': (t, y, e) => [1, 2].map(s => `${t}/${dots(t)}.S${two(s)}.1080p.WEB/${dots(t)}.S${two(s)}E01.${e}`),
  'a folder for each episode': (t, y, e) => [1, 2].map(n => `${t}/Season 1/${t} S01E${two(n)}/${t} S01E${two(n)}.${e}`),
  'no season folders': (t, y, e) => [1, 2].map(n => `${t}/${t} S01E${two(n)}.${e}`),
  '1x02': (t, y, e) => [1, 2].map(n => `${t}/Season 1/${t} 1x${two(n)} - Name.${e}`),
  'only numbers': (t, y, e) => [1, 2].map(n => `${t}/Season 1/${two(n)}${pick(['', ' - Name', '. Name', ' Name'])}.${e}`),
  'three figures': (t, y, e) => [1, 2].map(n => `${t}/Season 1/${t} 1${two(n)}.${e}`),
  'numbered through': (t, y, e) => [1, 2].map(n => `${t}/[Group] ${t} - ${two(n)} [1080p].${e}`),
  'versions of an episode': (t, y, e) => ['1080p', '720p'].map(v => `${t}/Season 1/${t} S01E01 - ${v}.${e}`),
  'another season than its folder': (t, y, e) => [`${t}/Season 2/${t} S01E05.${e}`, `${t}/Season 2/${t} S02E01.${e}`],
  'extras': (t, y, e) => [`${t}/Season 1/${t} S01E01.${e}`, `${t}/${pick(['Extras', 'Trailers', 'Season 1/Extras', 'Season 1/Featurettes'])}/thing.${e}`],
  'season in another language': (t, y, e) => [`${t}/${pick(['Staffel', 'Saison', 'Temporada', 'Sæson', 'Säsong'])} 1/${t} S01E01.${e}`],
  'a year in the title': (t, y, e) => [`${t} 1923/Season 1/${t} 1923 S01E01.${e}`],
  // Each with a number of its own, because Jellyfin takes those with the same for one (DIFF-5080).
  'loose': (t, y, e) => [`${t} S02E${100 + +(/\d+(?=qz?$)/.exec(t) ?? 0)}.${e}`],
  'loose, without a number': (t, y, e) => [`${t}.${e}`],
  'over a hundred': (t, y, e) => [99, 100, 1001].map(n => `${t}/Season 1/${t} S01E${n}.${e}`),
}
const put = f => { mkdirSync(dirname(f), { recursive: true }); copyFileSync(clip, f) }
const kinds = { Films: [FILMS, 'movies'], Shows: [SHOWS, 'tvshows'] }
if (mode === 'names') kinds.Mixed = [{ film: FILMS['as the guide says'], loose: FILMS.loose, series: SHOWS['as the guide says'] }, 'mixed']
/// While Peebee watches, each library has a second folder, as on another drive, where a show can have more of its episodes.
const DRIVES = mode === 'watch' ? ['', ' 2'] : ['']
/// Makes one case in `lib` and says what it is.
function grow(lib, lead, drive = '') { const all = kinds[lead][0], habit = pick(Object.keys(all)), files = [...new Set(all[habit](title(), year(), pick(EXT)))]; for (const f of files) put(join(lib, lead + drive, f)); return { lead: lead + drive, habit, files } }

const servers = []
async function serve(target) {
  const kid = spawn(process.execPath, [join(here, 'serve.mjs')], { env: { ...process.env, TARGET: target }, stdio: ['pipe', 'pipe', 'inherit'] }); let said = ''
  const s = await new Promise((done, fail) => { kid.stdout.on('data', d => { said += d; if (said.includes('\n')) done(JSON.parse(said)) }); kid.on('exit', c => fail(Error(`${target} ended with ${c}`))) })
  const one = { target, kid, api: new Api(s.url, 'fuzz', s.token, s.user) }; servers.push(one); return one
}
/// What a server lists: one line for each film or episode, by its file.
async function listed({ api }, lib) {
  const all = (await api.items('recursive=true&includeItemTypes=Movie,Episode,Series&fields=Path,MediaSources')).Items, out = new Map()
  for (const i of all) {
    if (!i.Path?.startsWith(`${lib}/`)) continue
    const files = i.Type === 'Series' ? [i.Path] : (i.MediaSources ?? []).map(m => m.Path).sort()
    out.set(relative(lib, i.Path), { kind: i.Type, name: i.Name, year: i.ProductionYear, ...(i.Type === 'Episode' ? { show: i.SeriesName, season: i.ParentIndexNumber, number: i.IndexNumber, end: i.IndexNumberEnd } : {}), files: files.map(f => relative(lib, f)), read: i.Type === 'Series' || i.RunTimeTicks > 0 })
  }
  return out
}
const idle = async s => (await s.api.get('/Library/VirtualFolders')).json.every(l => l.RefreshStatus === 'Idle')
const libraries = async (s, lib, watched) => { for (const [n, [, kind]] of Object.entries(kinds)) { const a = await addLibrary(s.api, n, kind, join(lib, n), watched); if (a.status !== 204) throw Error(`adding ${n}: ${a.status}`); for (const d of DRIVES.slice(1)) { const b = await s.api.post('/Library/VirtualFolders/Paths?refreshLibrary=false', { Name: n, PathInfo: { Path: join(lib, n + d) } }); if (b.status !== 204) throw Error(`adding a folder to ${n}: ${b.status}`) } } }
/// Scans, and waits until the list stays the same.
async function scanned(s, lib) {
  await s.api.post('/Library/Refresh'); const step = s.target === 'jellyfin' ? 1500 : 60; let last = '', same = 0
  for (const end = Date.now() + 120000; Date.now() < end;) { await sleep(step); const l = await listed(s, lib), now = JSON.stringify([...l].sort()); same = now === last && l.size && await idle(s) && [...l.values()].every(i => i.read) ? same + 1 : 0; last = now; if (same >= 3) return l }
  throw Error(`${s.target} did not finish its scan: ${JSON.stringify([...await listed(s, lib)].filter(([, i]) => !i.read).slice(0, 5))}`)
}
const line = i => i ? JSON.stringify({ ...i, read: undefined }) : 'not listed'
const finds = new Set(); let cases = 0, rounds = 0
const report = (key, text) => { process.exitCode = 1; if (!finds.has(key)) { finds.add(key); console.log(`\n${text}`) } }

async function names() {
  const both = await Promise.all(['jellyfin', 'peebee'].map(serve))
  for (const end = Date.now() + seconds * 1000; Date.now() < end; rounds++) {
    const lib = join(root, `n${rounds}`), made = []; for (const n of Object.keys(kinds)) { mkdirSync(join(lib, n), { recursive: true }); for (let i = 0; i < 40; i++) made.push(grow(lib, n)) }
    const [a, b] = await Promise.all(both.map(async s => { await libraries(s, lib, false); return scanned(s, lib) }))
    for (const c of made) {
      cases++; const tops = new Set(c.files.map(f => join(c.lead, f.split('/')[0]))), mine = l => [...l].filter(([p]) => tops.has(p.split('/').slice(0, 2).join('/'))), [x, y] = [mine(a), mine(b)], lines = []
      for (const p of new Set([...x, ...y].map(([p]) => p))) { const [i, j] = [x, y].map(l => l.find(([q]) => q === p)?.[1]); if (line(i) !== line(j)) lines.push(`   ${p}\n      Jellyfin: ${line(i)}\n      Peebee:   ${line(j)}`) }
      if (lines.length) report(`${c.lead} ${c.habit}`, `${c.lead}, ${c.habit}: ${c.files.join(' | ')}\n${lines.join('\n')}`)
    }
    for (const s of both) for (const n of Object.keys(kinds)) await s.api.del(`/Library/VirtualFolders?name=${n}&refreshLibrary=false`)
    rmSync(lib, { recursive: true })
  }
}

/// Every file and folder below `dir`, without the two libraries' own folders.
const below = (dir, d = dir) => readdirSync(d, { withFileTypes: true }).flatMap(e => { const p = join(d, e.name); return [{ path: relative(dir, p), folder: e.isDirectory(), link: e.isSymbolicLink() }, ...(e.isDirectory() ? below(dir, p) : [])] })
/// A file's extension: a video that is renamed changes to another kind now and then, a subtitle never.
const suffix = p => { const e = extname(p); return EXT.includes(e.slice(1)) ? `.${pick(EXT)}` : e }
const disk = d => { try { return JSON.stringify(readdirSync(d)) } catch (e) { return e.code } }
/// What may stay listed though it isn't there: films behind a link that leads nowhere (DIFF-18), and in a folder that is now empty, as when a drive isn't mounted (LIB-9).
function kept(lib, p) { for (let d = p; d.includes('/'); d = dirname(d)) { const at = join(lib, d); try { if (lstatSync(at).isSymbolicLink() && !existsSync(at)) return true; if (d !== p && existsSync(at)) return !readdirSync(at).length } catch {} } return false }
/// The episodes of a show that a fresh server doesn't list. While one of them is kept like that, so is its show.
const episodes = (now, right, show) => show.kind !== 'Series' ? [] : [...now].filter(([p, i]) => i.show === show.name && !right.has(p)).map(([p]) => p)
async function watch() {
  const [seen, fresh] = [await serve('peebee'), await serve('peebee')], lib = join(root, 'w'), aside = join(root, 'aside'); mkdirSync(aside)
  for (const n of Object.keys(kinds)) for (const d of DRIVES) { mkdirSync(join(lib, n + d), { recursive: true }); for (let i = 0; i < 5; i++) grow(lib, n, d) }
  // A library that empties keeps its films (LIB-9), so each has one that nobody touches.
  const stay = DRIVES.flatMap((d, i) => [`Films${d}/Anchor ${i} (2000)/Anchor ${i} (2000).mkv`, `Shows${d}/Anchor ${i}/Season 1/Anchor ${i} S01E01.mkv`]); for (const f of stay) put(join(lib, f))
  await libraries(seen, lib, true); await scanned(seen, lib)
  const did = []
  for (const end = Date.now() + seconds * 1000; Date.now() < end; rounds++) {
    did.push(`-- round ${rounds}`); const some = f => pick(below(lib).filter(e => e.path.includes('/') && !e.path.includes('Anchor') && (!f || f(e))))
    const to = p => { let q = p; while (existsSync(join(lib, q))) q = p.replace(/(\.\w+)?$/, ` ${used++}$1`); return q }
    const steps = {
      add: () => { const c = grow(lib, pick(['Films', 'Shows']), pick(DRIVES)); return c.files.map(f => join(c.lead, f)).join(' | ') },
      remove: () => { let { path } = some(); rmSync(join(lib, path), { recursive: true }); while (dirname(path).includes('/') && !readdirSync(join(lib, dirname(path))).length) { path = dirname(path); rmSync(join(lib, path), { recursive: true }) } return path },
      rename: () => { const { path, folder } = some(e => !e.link), n = pick([title(), `${title()} (${year()})`, `S01E${two(random(30))}`, 'Season 3', 'extras', '.hidden']), q = to(join(dirname(path), folder ? n : `${n}${suffix(path)}`)); renameSync(join(lib, path), join(lib, q)); return `${path} -> ${q}` },
      move: () => { const { path } = some(), dir = some(e => e.folder && !`${e.path}/`.startsWith(`${path}/`)); if (!dir) return 'nothing'; const q = to(join(dir.path, path.split('/').at(-1))); renameSync(join(lib, path), join(lib, q)); return `${path} -> ${q}` },
      'take away': () => { const { path } = some(e => !e.link); renameSync(join(lib, path), join(aside, `${used++}${suffix(path)}`)); return path },
      'bring in': () => { const [f] = readdirSync(aside); if (!f) return 'nothing'; const folder = statSync(join(aside, f)).isDirectory(), q = to(join(pick(['Films', 'Shows']) + pick(DRIVES), folder ? title() : `${title()}${suffix(f)}`)); renameSync(join(aside, f), join(lib, q)); return q },
      // Part of a show on the other drive, or a show that is only called the same.
      split: () => {
        const shows = below(lib).filter(e => e.folder && !e.link && /^Shows( 2)?\/[^/]+$/.test(e.path) && !e.path.includes('Anchor')); if (!shows.length) return 'nothing'
        const { path } = pick(shows), [drive, name] = path.split('/'), other = drive === 'Shows' ? 'Shows 2' : 'Shows', bare = name.replace(/ \(\d{4}\)$/, '')
        const key = n => n.replace(/ \(\d{4}\)$/, '').toLowerCase()
        // Nobody has it there twice, in capitals and without.
        const as = readdirSync(join(lib, other)).find(n => key(n) === key(name)) ?? pick([name, name, name.toLowerCase(), bare, `${bare} (${year()})`]), files = below(join(lib, path)).filter(e => !e.folder && !e.link); if (!files.length) return 'nothing'
        const f = pick(files).path, q = join(other, as, f); mkdirSync(dirname(join(lib, q)), { recursive: true }); if (maybe(2)) renameSync(join(lib, path, f), join(lib, q)); else put(join(lib, q.replace(/(\d)(\.\w+)$/, (_, d, e) => `${9 - d}${e}`)))
        return `${path}/${f} -> ${q}`
      },
      // A drive isn't mounted, and a moment later it is.
      unmount: () => { const d = pick(DRIVES.slice(1).flatMap(d => [`Films${d}`, `Shows${d}`]).concat('Films', 'Shows')); renameSync(join(lib, d), join(root, 'away')); mkdirSync(join(lib, d)); const back = () => { rmSync(join(lib, d), { recursive: true }); renameSync(join(root, 'away'), join(lib, d)) }; const end = Date.now() + 300 + random(1200); while (Date.now() < end); back(); return d },
      replace: () => { const f = some(e => !e.folder && !e.link); copyFileSync(clip, join(lib, f.path)); return f.path },
      link: () => { const f = some(e => e.folder), q = to(join(f.path.split('/')[0], title())); symlinkSync(join(lib, f.path), join(lib, q)); return `${q} => ${f.path}` },
      subtitle: () => { const f = some(e => !e.folder && !e.link), q = f.path.replace(/\.\w+$/, '.en.srt'); writeFileSync(join(lib, q), '1\n00:00:00,100 --> 00:00:00,900\nHello\n'); return q },
    }
    for (let n = 1 + random(6); n > 0; n--) { const what = pick(Object.keys(steps)); let how; try { how = steps[what]() } catch (e) { how = `(${e.code ?? e.message})` } did.push(`${what} ${how}`); cases++; if (maybe(3)) await sleep(random(1500)) }
    await libraries(fresh, lib, false); const right = await scanned(fresh, lib); let now, wrong
    for (const until = Date.now() + 12000; ;) { now = await listed(seen, lib); wrong = [...new Set([...right.keys(), ...now.keys()])].filter(p => line(right.get(p)) !== line(now.get(p)) && !(!right.has(p) && (kept(lib, p) || episodes(now, right, now.get(p)).some(e => kept(lib, e))))); if (!wrong.length || Date.now() > until) break; await sleep(100) }
    if (wrong.length) { report(`round ${rounds}`, `Round ${rounds}:\n${did.map(d => `   ${d}`).join('\n')}\n${wrong.map(p => `   ${p}\n      fresh:   ${line(right.get(p))}\n      watched: ${line(now.get(p))}\n      on disk: ${disk(join(lib, dirname(p)))}`).join('\n')}`); await scanned(seen, lib); const l = await listed(seen, lib); console.log(`\nAfter a scan that was asked for: ${wrong.every(p => line(right.get(p)) === line(l.get(p))) ? 'right' : 'still wrong'}`); return }
        for (const n of Object.keys(kinds)) await fresh.api.del(`/Library/VirtualFolders?name=${n}&refreshLibrary=false`)
  }
}

// ---- Strange names ----
// Letters of one to four bytes, those that grow or shrink in lower case, that are made of parts, that are written from
// the right, that nobody sees, and digits and spaces that aren't the usual ones.
const LETTERS = ['é', 'É', 'e\u0301', '\u0301', 'ß', 'ẞ', 'İ', 'ı', 'ﬁ', 'ǅ', 'Å', 'Å', 'Σ', 'ς', 'Ж', 'ñ', 'ø', '東', '京', 'シ', 'ｼ', 'ﾞ', '한', '\u1112\u1161\u11ab', 'ق', 'لا', 'ﷺ', 'हि', 'ไทย', '\u200f', '\u200d', '\ufeff', '\u00a0', '\u3000', '\u2028', '\u0085', '１', '٣', '²', 'Ⅳ', '🎬', '👩‍👩‍👧', '🇩🇰', '𝔘', '\u{10ffff}', '\ufffd', '\u0001', '\u007f', '\n', '\t', '"', '\\', "'", '%', '%2F', '&', '<', '#', '?', ';', '$(x)', '{0}', '|', '*', ':']
// Not UTF-8: a byte that never is, half a letter, one that is written too long, half of a pair, and Latin-1.
const BYTES = [[0xff], [0xc3], [0xe6, 0x9d], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf8, 0x88, 0x80, 0x80, 0x80], [0xe9]].map(b => Buffer.from(b))
const bytes = f => Buffer.concat([Buffer.from(root + '/'), f]), write = f => { const at = bytes(f), dir = at.subarray(0, at.lastIndexOf(0x2f)); mkdirSync(dir, { recursive: true }); copyFileSync(clip, at) }
/// Puts something strange into one to three words of these paths, wherever they stand in them, so that what belongs
/// together still does. What makes a file a video stays.
function twist(files) {
  const words = [...new Set(files.flatMap(f => f.slice(0, f.length - extname(f).length).split(/[/ ._()[\]-]+/).filter(Boolean)))], out = files.map(f => [Buffer.from(f)]), change = new Map()
  for (let n = 1 + random(3); n > 0; n--) { const w = pick(words), c = [...w], at = maybe(2) ? 0 : random(c.length + 1), what = maybe(6) ? pick(BYTES) : Buffer.from(pick(LETTERS)); change.set(w, Buffer.concat([Buffer.from(c.slice(0, at).join('')), what, Buffer.from(c.slice(at + random(3)).join(''))])) }
  return out.map(([f], k) => { const stem = files[k].slice(0, files[k].length - extname(files[k]).length); return Buffer.concat([...stem.split(/([/ ._()[\]-]+)/).map(x => change.get(x) ?? Buffer.from(x)), Buffer.from(extname(files[k]))]) })
}
async function strange() {
  const s = await serve('peebee'), log = []
  for (const end = Date.now() + seconds * 1000; Date.now() < end; rounds++) {
    const lib = join(root, `s${rounds}`), twins = [], odd = []; for (const n of Object.keys(kinds)) mkdirSync(join(lib, n), { recursive: true })
    for (let i = 0; i < 30; i++) {
      // The same case twice: with an ordinary title and with a strange one. Both have to be understood the same way.
      const lead = pick(Object.keys(kinds)), all = kinds[lead][0], habit = pick(Object.keys(all).filter(h => h !== 'a very long name')), was = title(), y = year(), e = pick(EXT), from = r
      const plain = [...new Set(all[habit](was, y, e))], w = was.split(' '); w[0] = [...w[0]].flatMap(c => maybe(3) ? [c, pick(LETTERS)] : [c]).join('').trim(); r = from
      const n = used; const other = [...new Set(all[habit](`${w.join(' ')}z`, y, e))]; used = n
      if (other.some(f => f.split('/').some(x => Buffer.byteLength(x) > 250))) continue
      twins.push({ lead, habit, plain, other }); for (const f of [...plain, ...other]) write(Buffer.from(`s${rounds}/${lead}/${f}`))
    }
    for (let i = 0; i < 40; i++) {
      const lead = pick(Object.keys(kinds)), all = kinds[lead][0], files = twist([...new Set(all[pick(Object.keys(all))](title(), year(), pick(EXT)))]).map(f => Buffer.concat([Buffer.from(`s${rounds}/${lead}/`), f]))
      for (const f of files) {
        // Too long for the system, or two that are one now.
        try { write(f) } catch { continue }
        odd.push(f); const stem = f.subarray(0, f.lastIndexOf(0x2e))
        if (maybe(3)) try { writeFileSync(bytes(Buffer.concat([stem, Buffer.from(pick(['.en.srt', '.é.srt', '.東京.forced.vtt', '.ß.İ.ass', '.', ' - É.srt']))])), '1\n00:00:00,100 --> 00:00:00,900\nHello\n') } catch { /* Too long. */ }
      }
    }
    let l
    try { await libraries(s, lib, maybe(2)); l = await scanned(s, lib) } catch (e) { report(`round ${rounds}`, `Round ${rounds}: ${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ''}\n${odd.map(o => `   ${JSON.stringify(o.toString())}`).join('\n')}`); return }
    const under = (lead, files) => { const tops = new Set(files.map(f => join(lead, f.split('/')[0]))); return [...l].filter(([p]) => tops.has(p.split('/').slice(0, 2).join('/'))).map(([, i]) => JSON.stringify([i.kind, i.year, i.season, i.number, i.end, i.files.length, i.read])).sort() }
    for (const t of twins) { cases++; const [a, b] = [under(t.lead, t.plain), under(t.lead, t.other)]; if (JSON.stringify(a) !== JSON.stringify(b)) report(`${t.lead} ${t.habit}`, `${t.lead}, ${t.habit}:\n   ${t.plain.map(f => JSON.stringify(f)).join(' | ')}\n      ${a}\n   ${t.other.map(f => JSON.stringify(f)).join(' | ')}\n      ${b}`) }
    cases += odd.length
    // Everything that is asked about an item has to work with its name too.
    for (const i of (await s.api.items('recursive=true&fields=Path,MediaSources,SortName,MediaStreams')).Items) {
      const u = `userId=${s.api.userId}`, first = [...i.Name], asks = [...(i.Type === 'Movie' || i.Type === 'Episode' ? [`/Items/${i.Id}/PlaybackInfo?${u}`] : []), `/Items/${i.Id}?${u}`, `/Items?${u}&recursive=true&searchTerm=${encodeURIComponent(first.slice(0, 1 + random(4)).join(''))}`, `/Items?${u}&recursive=true&nameStartsWith=${encodeURIComponent(first[0] ?? '')}`]
      for (const a of asks) { const x = await s.api.get(a).catch(e => ({ status: `${e.cause?.code ?? e.message}` })); if (x.status !== 200) report(`ask ${a.split('?')[0].replace(i.Id, 'ID')}`, `${JSON.stringify(i.Name)}: ${a} is ${x.status}`) }
    }
    for (const n of Object.keys(kinds)) await s.api.del(`/Library/VirtualFolders?name=${n}&refreshLibrary=false`)
    rmSync(lib, { recursive: true })
  }
}

console.log(`seed ${seed}`)
try { await ({ names, watch, strange }[mode])(); console.log(`\n${rounds} rounds, ${cases} ${mode === 'watch' ? 'changes' : 'cases'}, ${finds.size} finds (seed ${seed})`) } finally {
  await Promise.all(servers.map(s => new Promise(d => { s.kid.on('exit', d); s.kid.stdin.end() }))); rmSync(root, { recursive: true, force: true })
}
process.exit()
