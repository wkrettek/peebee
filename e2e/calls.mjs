// Every call the server answers, and who may make it. AUTH-11 tries each of them as every kind of caller,
// and fails if the server's code has a route that isn't here. So a new route needs a line, and writing it
// is the moment to decide who may use it.
//
//   open     anyone
//   user     whoever is signed in, about themselves
//   account  the same, but the area checks for itself whose account it is
//   admin    administrators
//   closed   nobody, once setup is finished
//
// `route` is as in api.blood: `*` is an ID and `#` a number. `ask` is the address to try, if the route won't
// do as one. `answer` is what those who may make the call get. A call that would change something asks for
// what isn't there, or sends what can't be read, because it only has to get past the door.
// In an address, FILM, PICTURED and SHOW stand for the ID of a film, of one with a poster and of a show, and
// ME for that of the user the call is about.
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOWHERE, TARGET } from './lib.mjs'

const BROKEN = '{'
const call = (who, answer, route, ask, body) => ({ who, answer, route, method: route.split(' ')[0], ask: ask ?? `/${route.split(' ')[1].replace('*', 'FILM').replace('#', '0')}`, body })
export const CALLS = [
  call('open', 302, 'GET '), call('open', TARGET === 'jellyfin' ? 301 : 302, 'GET web'), call('open', 200, 'GET system/ping'), call('open', 200, 'POST system/ping'),
  call('open', 200, 'GET system/info/public'), call('open', 200, 'GET quickconnect/enabled'), call('open', 200, 'GET branding/configuration'),
  call('open', 200, 'GET users/public'), call('open', 400, 'POST users/authenticatebyname', undefined, BROKEN),
  call('open', 200, 'GET items/*/images/primary', '/items/PICTURED/images/primary'), call('open', 200, 'GET items/*/images/primary/#', '/items/PICTURED/images/primary/0'),

  call('closed', 401, 'GET startup/user'), call('closed', 401, 'POST startup/user', undefined, { Name: 'mallory', Password: 'x' }), call('closed', 401, 'POST startup/complete'),

  call('admin', 200, 'GET users'), call('admin', 400, 'POST users/new', undefined, BROKEN), call('admin', 404, 'DELETE users/*', `/users/${NOWHERE}`),
  call('admin', 200, 'GET library/virtualfolders'), call('admin', 400, 'POST library/virtualfolders', '/library/virtualfolders?name=', {}),
  call('admin', 404, 'DELETE library/virtualfolders', '/library/virtualfolders?name=nothing'), call('admin', 204, 'POST library/refresh'),
  call('admin', 200, 'GET environment/drives'), call('admin', 200, 'GET environment/defaultdirectorybrowser'),
  call('admin', 200, 'GET environment/directorycontents', '/environment/directorycontents?path=/'), call('admin', 200, 'GET environment/parentpath', '/environment/parentpath?path=/tmp'),
  call('admin', 204, 'POST environment/validatepath', undefined, { Path: '/' }),
  ...['', '/#'].flatMap(n => [call('admin', 400, `POST items/*/images/primary${n}`, undefined, {}), call('admin', 404, `DELETE items/*/images/primary${n}`, `/items/${NOWHERE}/images/primary${n.replace('#', '0')}`)]),

  call('account', 200, 'GET users/me'), call('account', 200, 'GET users/*', '/users/ME'),
  call('account', 400, 'POST users/password', undefined, BROKEN), call('account', 400, 'POST users/*/password', '/users/ME/password', BROKEN),

  call('user', 200, 'GET system/info'), call('user', 200, 'GET system/endpoint'), call('user', 200, 'GET playback/bitratetest', '/playback/bitratetest?size=10'),
  call('user', 404, 'GET socket'), call('user', 204, 'POST sessions/logout'), call('user', 200, 'GET sessions', '/sessions?controllableByUserId=ME'),
  call('user', 204, 'POST sessions/capabilities'), call('user', 204, 'POST sessions/capabilities/full', undefined, {}),
  ...['', '/progress', '/stopped'].map(x => call('user', 204, `POST sessions/playing${x}`, undefined, { ItemId: NOWHERE })),
  call('user', 400, 'POST users/configuration', undefined, BROKEN),
  call('user', 200, 'GET displaypreferences/usersettings', '/displaypreferences/usersettings?client=calls'), call('user', 400, 'POST displaypreferences/usersettings', '/displaypreferences/usersettings?client=calls', BROKEN),
  ...['userviews', 'items', 'items/latest', 'items/counts', 'items/filters', 'items/filters2', 'useritems/resume', 'shows/nextup', 'artists', 'persons', 'studios', 'genres', 'livetv/programs', 'syncplay/list'].map(x => call('user', 200, `GET ${x}`)),
  ...['', '/ancestors', '/similar', '/intros', '/collections', '/specialfeatures', '/localtrailers', '/thememedia', '/playbackinfo'].map(x => call('user', 200, `GET items/*${x}`)),
  call('user', 200, 'POST items/*/playbackinfo', undefined, {}), call('user', 200, 'GET mediasegments/*'),
  call('user', 200, 'GET shows/*/seasons', '/shows/SHOW/seasons'), call('user', 200, 'GET shows/*/episodes', '/shows/SHOW/episodes'),
  call('user', 200, 'GET useritems/*/userdata'),
  ...['userplayeditems', 'userfavoriteitems'].flatMap(x => ['POST', 'DELETE'].map(m => call('user', 404, `${m} ${x}/*`, `/${x}/${NOWHERE}`))),
  call('user', 200, 'GET videos/*/stream', '/videos/FILM/stream?static=true'), call('user', 200, 'GET videos/*/master.m3u8'), call('user', 200, 'GET videos/*/main.m3u8'),
  call('user', 404, 'GET videos/*/hls1/main/99999.ts'), call('user', 404, 'GET videos/*/trickplay/#/99999.jpg', '/videos/FILM/trickplay/320/99999.jpg'),
  call('user', 404, 'GET videos/*/*/subtitles/#/stream.vtt', '/videos/FILM/FILM/subtitles/99/stream.vtt'), call('user', 404, 'GET videos/*/*/subtitles/#/#/stream.vtt', '/videos/FILM/FILM/subtitles/99/0/stream.vtt'),
  call('user', 204, 'DELETE videos/activeencodings', '/videos/activeencodings?playSessionId=nothing'),
  // The addresses of older apps, which name the user.
  ...['items', 'items/FILM', 'items/latest', 'items/resume', 'views'].map(x => call('user', 200, `GET users/*/${x.replace('FILM', '*')}`, `/users/ME/${x}`)),
  ...['playeditems', 'favoriteitems'].flatMap(x => ['POST', 'DELETE'].map(m => call('user', 404, `${m} users/*/${x}/*`, `/users/ME/${x}/${NOWHERE}`))),
  call('user', 400, 'POST users/*/configuration', '/users/ME/configuration', BROKEN),
]

/// Where Jellyfin lets in someone that Peebee doesn't: a stranger (DIFF-1), or a user (DIFF-7).
export const JELLYFIN_LETS_IN = { stranger: ['GET socket', 'GET videos/*/stream', 'GET videos/*/*/subtitles/#/stream.vtt', 'GET videos/*/*/subtitles/#/#/stream.vtt'], user: ['GET users'] }

/// The routes in the server's code that aren't in the list. One that ends in `/` or `.` is the start of several.
export function unlisted() {
  const server = join(dirname(fileURLToPath(import.meta.url)), '../server'), routes = CALLS.map(c => c.route)
  const code = readdirSync(server).filter(f => f.endsWith('.blood')).map(f => readFileSync(join(server, f), 'utf8').split(/^test "/m)[0]).join('\n')
  const found = [...new Set([...code.matchAll(/"((?:GET|POST|DELETE) [a-z][^"$]*)"/g)].map(m => m[1]))]
  if (found.length < 80) throw Error(`only ${found.length} routes found: has the way they are written changed?`)
  return found.filter(r => !(/[/.]$/.test(r) ? routes.some(x => x.startsWith(r)) : routes.includes(r)))
}
