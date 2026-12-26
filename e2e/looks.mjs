// Pictures of the app with a library that looks like one: made-up films and shows, with posters.
//   MEDIA=~/.peebee/media node e2e/looks.mjs OUT [web|native] [WxH]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, copyFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
const root = process.env.TREE ?? process.cwd(), out = process.argv[2], [w, h] = (process.argv[4] ?? '1280x800').split('x').map(Number)
process.env.CLIENT = process.argv[3] ?? 'web'
const { readyServer, addLibrary, scan, sleep, MEDIA, USER, PASS } = await import(join(root, 'e2e/lib.mjs'))
const { Person, SIZE } = await import(join(root, 'e2e/clients.mjs')); SIZE.width = w; SIZE.height = h
mkdirSync(out, { recursive: true })
const films = ['The Salt Road', 'Northern Quiet', 'A House of Glass', 'Paper Moons', 'The Last Ferry', 'Copper Sky', 'Harbour Lights', 'Every Small Thing', 'The Beekeeper of Lisse', 'Midnight at the Observatory', 'Falling Slowly', 'Wolves of Marrow', 'Ember', 'The Long Way Down to the River', 'Zero Hour', 'Island of Dogs and Men', 'Kingfisher', 'Under Tin Roofs', 'Velvet', 'Yesterday Again']
const shows = ['Lighthouse', 'The Cartographers', 'Second Street', 'Night Shift', 'Orchard']
const lib = '/tmp/look/media', video = join(MEDIA, 'movies/Long Drift (2010)/Long Drift (2010).mp4')
if (!existsSync(join(lib, 'done'))) {
  const py = `
import sys,hashlib,textwrap,random
from PIL import Image,ImageDraw,ImageFont
name,path=sys.argv[1:]
r=random.Random(name); import colorsys
h=r.random(); c1=tuple(int(x*255) for x in colorsys.hsv_to_rgb(h,.55,.75)); c2=tuple(int(x*255) for x in colorsys.hsv_to_rgb((h+.12)%1,.8,.18))
W,H=600,900; im=Image.new('RGB',(W,H)); d=ImageDraw.Draw(im)
for y in range(H):
  t=y/H; d.line([(0,y),(W,y)],fill=tuple(int(a*(1-t)+b*t) for a,b in zip(c1,c2)))
k=r.randint(0,3)
if k==0: d.ellipse([150,130,470,450],fill=tuple(min(255,x+50) for x in c1))
if k==1:
  for i in range(5): d.polygon([(i*160-100,620),(i*160+40,300+r.randint(0,150)),(i*160+180,620)],fill=tuple(max(0,x-40-i*8) for x in c1))
if k==2:
  for i in range(9): d.rectangle([40+i*60,420-r.randint(0,260),82+i*60,640],fill=tuple(max(0,x-60) for x in c1))
if k==3:
  for i in range(14): d.arc([60-i*10,200+i*26,540+i*10,520+i*26],200,340,fill=tuple(min(255,x+40) for x in c1),width=5)
f=ImageFont.truetype('/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf',62)
y=660
for l in textwrap.wrap(name,13): d.text((44,y),l,font=f,fill=(255,250,240)); y+=66
im.save(path,quality=88)`
  const poster = (n, p) => execFileSync('python3', ['-c', py, n, p])
  films.forEach((f, i) => { const d = join(lib, 'films', `${f} (${1994 + i})`); mkdirSync(d, { recursive: true }); copyFileSync(video, join(d, `${f} (${1994 + i}).mp4`)); poster(f, join(d, 'poster.jpg')) })
  shows.forEach(s => { const d = join(lib, 'shows', s); poster(s, (mkdirSync(d, { recursive: true }), join(d, 'poster.jpg'))); for (const e of [1, 2, 3, 4]) { mkdirSync(join(d, 'Season 1'), { recursive: true }); copyFileSync(video, join(d, 'Season 1', `${s} S01E0${e} - ${['Arrivals', 'The Letter', 'Low Tide', 'What Was Said'][e - 1]}.mp4`)) } })
  writeFileSync(join(lib, 'done'), '')
}
const { server, admin: api } = await readyServer()
// Only the made-up ones. The tests' own "Shows" would be in the way.
for (const l of (await api.get('/Library/VirtualFolders')).json) await api.del(`/Library/VirtualFolders?name=${encodeURIComponent(l.Name)}&refreshLibrary=false`)
for (const [n, kind] of [['Films', 'movies'], ['Shows', 'tvshows']]) { const r = await addLibrary(api, n, kind, join(lib, n.toLowerCase())); if (r.status !== 204) throw Error(`adding ${n}: ${r.status}`) }
const all = async t => (await api.get(`/Items?recursive=true&includeItemTypes=${t}&fields=SeriesName&sortBy=SortName`)).json.Items
await scan(api, 'everything', async () => { const l = [...await all('Movie'), ...await all('Episode')]; return l.length >= 40 && l.every(i => i.RunTimeTicks > 0) })
const m = await all('Movie'), e = await all('Episode'), at = async (i, s) => { const b = { ItemId: i.Id, MediaSourceId: i.Id, PlaySessionId: 'x', PositionTicks: s * 1e7, PlayMethod: 'DirectPlay', CanSeek: true }; await api.post('/Sessions/Playing', b); await api.post('/Sessions/Playing/Stopped', b) }
await at(m[3], 60); await at(e[5], 210); await at(m[8], 330); await at(m[14], 140); await api.post(`/UserPlayedItems/${e[0].Id}?userId=${api.userId}`); await api.post(`/UserPlayedItems/${e[8].Id}?userId=${api.userId}`); await api.post(`/UserPlayedItems/${m[2].Id}?userId=${api.userId}`)
const person = new Person(server.url), app = await person.open(), shot = async n => { await sleep(700); await app.screenshot(join(out, `${n}.png`)); console.log(n) }
try {
  await app.see('Sign in', { role: 'button' }); await sleep(2500); await shot('1-sign-in')
  if (process.env.CLIENT === 'native') await app.fill('Server', server.url)
  await app.fill('Name', USER); await app.fill('Password', 'wrong'); await app.click('Sign in', 'button'); await sleep(1500); await shot('2-wrong')
  await app.fill('Password', PASS); await app.click('Sign in', 'button'); await app.see('Settings', { role: 'button' }); await sleep(2500); await shot('3-home')
  await app.click('Films', 'button'); await sleep(1500); await shot('4-library'); await app.click(m[2].Name.replace(/ \(\d+\)$/, ''), 'button'); await sleep(1200); await shot('5-film'); await app.click('Back', 'button'); await app.click('Back', 'button')
  await app.click('Shows', 'button'); await sleep(1000); await app.click('Lighthouse', 'button'); await sleep(1200); await shot('6-show'); await app.click('Back', 'button'); await app.click('Back', 'button')
  await app.click('Settings', 'button'); await shot('7-settings')
} catch (err) { console.log(String(err).slice(0, 400)); await shot('x-error') } finally { await person.leave().catch(() => {}); await server.close?.().catch(() => {}); process.exit(0) }
