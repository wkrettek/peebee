// Who may make each call: AUTH-11 in SPEC.md. `e2e/run.sh spec` fails if the server's code has a call
// without a row here, so nobody can add one without deciding this. server.test.mjs tries every row.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// anyone   without a sign-in
// user     any user, for themselves: with another user's ID it is 403, even for an administrator (DIFF-16)
// account  any user for their own account, and an administrator for everyone's
// admin    administrators only
// setup    nobody, once setup is finished
//
// `at` gives the address: `me` is the user it is about, `film` a film and `none` an ID that nothing has.
// What an administrator may do for real is asked for in a way that changes nothing, such as for `none`.
// `jellyfin` is for calls where it lets in others than we do: `anyone`, or `signed` for every user, whoever
// it is about. `talks` is for calls that our own protocol may ask as well: PROTO-6, and the list in server/talk.blood.
const film = rest => c => `/Items/${c.film}${rest}`, video = rest => c => `/Videos/${c.film}${rest}`, mine = rest => c => `/Users/${c.me}${rest}`
const row = (who, at, more = {}) => ({ who, at: typeof at === 'string' ? () => at : at, ...more })
// A track that isn't there, so that no ffmpeg is started.
const NO_TRACK = '?VideoStreamIndex=99'
// `dry` is for what would end the server: it is only tried by those who may not, and not on Jellyfin (DIFF-748).
// 400 once it is clear who is asking, and before any password's hash is worked out, which is slow.
const EMPTY = { body: () => undefined }
const FOR_ALL = { jellyfin: 'anyone' } // DIFF-1
const FOR_USERS = { jellyfin: 'signed' } // DIFF-7

export const CALLS = {
  'GET ': row('anyone', '/'),
  'GET web': row('anyone', '/web'),
  'GET system/info/public': row('anyone', '/System/Info/Public'),
  'GET system/ping': row('anyone', '/System/Ping'),
  'POST system/ping': row('anyone', '/System/Ping'),
  'GET getutctime': row('anyone', '/GetUtcTime'),
  'GET quickconnect/enabled': row('anyone', '/QuickConnect/Enabled'),
  'POST quickconnect/initiate': row('anyone', '/QuickConnect/Initiate'),
  'GET quickconnect/connect': row('anyone', '/QuickConnect/Connect?secret=x'),
  'POST users/authenticatewithquickconnect': row('anyone', '/Users/AuthenticateWithQuickConnect', EMPTY),
  'GET branding/configuration': row('anyone', '/Branding/Configuration'),
  'GET branding/splashscreen': row('anyone', '/Branding/Splashscreen'),
  'POST branding/splashscreen': row('admin', '/Branding/Splashscreen'),
  'DELETE branding/splashscreen': row('admin', '/Branding/Splashscreen'),
  'GET branding/css': row('anyone', '/Branding/Css'),
  'GET branding/css.css': row('anyone', '/Branding/Css.css'),
  'GET users/public': row('anyone', '/Users/Public'),
  'POST users/authenticatebyname': row('anyone', '/Users/AuthenticateByName', EMPTY),
  'GET items/*/images/primary': row('anyone', film('/Images/Primary')),
  'GET items/*/images/primary/#': row('anyone', film('/Images/Primary/0')),
  'GET items/*/images/backdrop': row('anyone', film('/Images/Backdrop')),
  'GET items/*/images/backdrop/#': row('anyone', film('/Images/Backdrop/0')),
  'GET items/*/images/logo': row('anyone', film('/Images/Logo')),
  'GET items/*/images/logo/#': row('anyone', film('/Images/Logo/0')),
  'GET items/*/images/thumb': row('anyone', film('/Images/Thumb')),
  'GET items/*/images/thumb/#': row('anyone', film('/Images/Thumb/0')),
  'GET items/*/images/banner': row('anyone', film('/Images/Banner')),
  'GET items/*/images/banner/#': row('anyone', film('/Images/Banner/0')),
  'GET items/*/images/art': row('anyone', film('/Images/Art')),
  'GET items/*/images/art/#': row('anyone', film('/Images/Art/0')),
  'GET items/*/images/disc': row('anyone', film('/Images/Disc')),
  'GET items/*/images/disc/#': row('anyone', film('/Images/Disc/0')),

  'GET startup/user': row('setup', '/Startup/User'),
  'POST startup/user': row('setup', '/Startup/User'),
  'POST startup/complete': row('setup', '/Startup/Complete'),

  'POST quickconnect/authorize': row('user', '/QuickConnect/Authorize?code=0'),
  'GET system/info': row('user', '/System/Info'),
  'GET system/configuration': row('user', '/System/Configuration'),
  'GET system/configuration/metadata': row('user', '/System/Configuration/metadata'),
  'GET system/configuration/xbmcmetadata': row('user', '/System/Configuration/xbmcmetadata'),
  'GET system/configuration/encoding': row('user', '/System/Configuration/encoding'),
  'GET system/configuration/network': row('user', '/System/Configuration/network'),
  'GET system/configuration/branding': row('user', '/System/Configuration/branding'),
  'GET localization/cultures': row('user', '/Localization/Cultures'),
  'GET localization/countries': row('user', '/Localization/Countries'),
  'GET localization/options': row('user', '/Localization/Options'),
  'GET system/endpoint': row('user', '/System/Endpoint'),
  'GET playback/bitratetest': row('user', '/Playback/BitrateTest?size=10'),
  'GET socket': row('user', '/socket', FOR_ALL),
  'GET users/me': row('user', '/Users/Me', { talks: true }),
  'POST users/configuration': row('user', '/Users/Configuration'),
  'GET displaypreferences': row('user', '/DisplayPreferences/usersettings?client=access'),
  'POST displaypreferences': row('user', '/DisplayPreferences/usersettings?client=access'),
  'POST sessions/capabilities': row('user', '/Sessions/Capabilities'),
  'POST sessions/capabilities/full': row('user', '/Sessions/Capabilities/Full'),
  'GET sessions': row('user', c => `/Sessions?controllableByUserId=${c.me}`),
  'POST sessions/*/playing': row('user', c => `/Sessions/${c.none}/Playing?playCommand=PlayNow&itemIds=${c.film}`),
  'POST sessions/*/playing/': row('user', c => `/Sessions/${c.none}/Playing/Pause`),
  'POST sessions/*/command': row('user', c => `/Sessions/${c.none}/Command`, { body: () => ({ Name: 'Mute' }) }),
  'POST sessions/*/command/': row('user', c => `/Sessions/${c.none}/Command/Mute`),
  'POST sessions/*/system/': row('user', c => `/Sessions/${c.none}/System/GoHome`),
  'POST sessions/*/message': row('user', c => `/Sessions/${c.none}/Message`, { body: () => ({ Text: 'x' }) }),
  'POST sessions/*/viewing': row('user', c => `/Sessions/${c.none}/Viewing?itemType=Movie&itemId=${c.film}&itemName=x`),
  'POST sessions/playing/ping': row('user', '/Sessions/Playing/Ping?playSessionId=access'),
  'POST sessions/playing': row('user', '/Sessions/Playing', { talks: true }),
  'POST sessions/playing/progress': row('user', '/Sessions/Playing/Progress', { talks: true }),
  'POST sessions/playing/stopped': row('user', '/Sessions/Playing/Stopped', { talks: true }),
  'GET syncplay/list': row('user', '/SyncPlay/List'),
  'GET syncplay/*': row('user', c => `/SyncPlay/${c.none}`),
  // For whoever is in a group. Outside of one, only an administrator gets anything but 403.
  'POST syncplay/leave': row('admin', '/SyncPlay/Leave'),
  'POST syncplay/setnewqueue': row('admin', '/SyncPlay/SetNewQueue'),
  'POST syncplay/queue': row('admin', '/SyncPlay/Queue'),
  'POST syncplay/setplaylistitem': row('admin', '/SyncPlay/SetPlaylistItem'),
  'POST syncplay/removefromplaylist': row('admin', '/SyncPlay/RemoveFromPlaylist'),
  'POST syncplay/moveplaylistitem': row('admin', '/SyncPlay/MovePlaylistItem'),
  'POST syncplay/nextitem': row('admin', '/SyncPlay/NextItem'),
  'POST syncplay/previousitem': row('admin', '/SyncPlay/PreviousItem'),
  'POST syncplay/setrepeatmode': row('admin', '/SyncPlay/SetRepeatMode'),
  'POST syncplay/setshufflemode': row('admin', '/SyncPlay/SetShuffleMode'),
  'POST syncplay/setignorewait': row('admin', '/SyncPlay/SetIgnoreWait'),
  'POST syncplay/pause': row('admin', '/SyncPlay/Pause'),
  'POST syncplay/unpause': row('admin', '/SyncPlay/Unpause'),
  'POST syncplay/stop': row('admin', '/SyncPlay/Stop'),
  'POST syncplay/seek': row('admin', '/SyncPlay/Seek'),
  'POST syncplay/buffering': row('admin', '/SyncPlay/Buffering'),
  'POST syncplay/ready': row('admin', '/SyncPlay/Ready'),
  // Puts the caller into one, so it comes last.
  'POST syncplay/new': row('user', '/SyncPlay/New'),
  'POST syncplay/join': row('user', '/SyncPlay/Join'),
  'POST syncplay/ping': row('user', '/SyncPlay/Ping'),

  'GET userviews': row('user', '/UserViews', { talks: true }),
  'GET items': row('user', '/Items?recursive=true', { talks: true }),
  'GET items/latest': row('user', '/Items/Latest', { talks: true }),
  'GET search/hints': row('user', '/Search/Hints?searchTerm=re'),
  'GET items/suggestions': row('user', '/Items/Suggestions'),
  'GET shows/upcoming': row('user', '/Shows/Upcoming'),
  'GET items/counts': row('user', '/Items/Counts'),
  'GET items/filters': row('user', '/Items/Filters', { talks: true }),
  'GET items/filters2': row('user', '/Items/Filters2'),
  'GET items/*': row('user', film(''), { talks: true }),
  'GET items/*/ancestors': row('user', film('/Ancestors')),
  'GET items/*/similar': row('user', film('/Similar')),
  'GET items/*/intros': row('user', film('/Intros')),
  'GET items/*/collections': row('user', film('/Collections'), { talks: true }),
  'GET items/*/specialfeatures': row('user', film('/SpecialFeatures')),
  'GET items/*/localtrailers': row('user', film('/LocalTrailers')),
  'GET items/*/thememedia': row('user', film('/ThemeMedia')),
  'GET mediasegments/*': row('user', c => `/MediaSegments/${c.film}`),
  'GET shows/nextup': row('user', '/Shows/NextUp', { talks: true }),
  'GET shows/*/seasons': row('user', c => `/Shows/${c.show}/Seasons`, { talks: true }),
  'GET shows/*/episodes': row('user', c => `/Shows/${c.show}/Episodes`, { talks: true }),
  'GET artists': row('user', '/Artists'),
  'GET genres': row('user', '/Genres', { talks: true }),
  'GET persons': row('user', '/Persons'),
  'GET studios': row('user', '/Studios'),
  'GET persons/name': row('user', '/Persons/No%20Such%20Person'),
  'GET genres/name': row('user', '/Genres/No%20Such%20Genre'),
  'GET studios/name': row('user', '/Studios/No%20Such%20Studio'),
  'GET livetv/programs': row('user', '/LiveTv/Programs'),

  // For a playlist or a collection. Nothing else can be deleted.
  'DELETE items/*': row('user', c => `/Items/${c.none}`),
  'DELETE items': row('user', '/Items'),
  'POST playlists': row('user', '/Playlists'),
  'GET playlists/*': row('user', c => `/Playlists/${c.none}`, { talks: true }),
  'POST playlists/*': row('user', c => `/Playlists/${c.none}`),
  'GET playlists/*/items': row('user', c => `/Playlists/${c.none}/Items`, { talks: true }),
  'POST playlists/*/items': row('user', c => `/Playlists/${c.none}/Items?ids=${c.film}`),
  'DELETE playlists/*/items': row('user', c => `/Playlists/${c.none}/Items?entryIds=${c.film}`),
  'POST playlists/*/items/*/move/#': row('user', c => `/Playlists/${c.none}/Items/${c.film}/Move/0`),
  'GET playlists/*/users': row('user', c => `/Playlists/${c.none}/Users`),
  'GET playlists/*/users/*': row('user', c => `/Playlists/${c.none}/Users/${c.none}`, { talks: true }),
  'POST playlists/*/users/*': row('user', c => `/Playlists/${c.none}/Users/${c.none}`),
  'DELETE playlists/*/users/*': row('user', c => `/Playlists/${c.none}/Users/${c.none}`),
  'POST collections': row('admin', '/Collections'),
  'POST collections/*/items': row('admin', c => `/Collections/${c.none}/Items?ids=${c.none}`),
  'DELETE collections/*/items': row('admin', c => `/Collections/${c.none}/Items?ids=${c.none}`),

  'GET useritems/resume': row('user', '/UserItems/Resume', { talks: true }),
  'GET useritems/*/userdata': row('user', c => `/UserItems/${c.film}/UserData`),
  'POST useritems/*/userdata': row('user', c => `/UserItems/${c.film}/UserData`, { talks: true }),
  'POST userplayeditems/*': row('user', c => `/UserPlayedItems/${c.film}`, { talks: true }),
  'DELETE userplayeditems/*': row('user', c => `/UserPlayedItems/${c.film}`, { talks: true }),
  'POST userfavoriteitems/*': row('user', c => `/UserFavoriteItems/${c.film}`, { talks: true }),
  'DELETE userfavoriteitems/*': row('user', c => `/UserFavoriteItems/${c.film}`, { talks: true }),

  'GET items/*/download': row('user', film('/Download')),
  'GET items/*/file': row('user', film('/File')),
  'GET items/*/playbackinfo': row('user', film('/PlaybackInfo')),
  'POST items/*/playbackinfo': row('user', film('/PlaybackInfo')),
  'GET audio/*/': row('user', c => `/Audio/${c.none}/stream?static=true`, FOR_ALL),
  'GET audio/*/universal': row('user', c => `/Audio/${c.none}/universal?container=mp3,flac`),
  'GET audio/*/lyrics': row('user', c => `/Audio/${c.none}/Lyrics`),
  'GET videos/*/': row('user', video('/stream?static=true'), FOR_ALL),
  'GET videos/*/additionalparts': row('user', video('/AdditionalParts'), { talks: true }),
  'GET videos/*/master.m3u8': row('user', video(`/master.m3u8${NO_TRACK}`)),
  'GET videos/*/main.m3u8': row('user', video(`/main.m3u8${NO_TRACK}`)),
  'GET videos/*/hls1/main/': row('user', video(`/hls1/main/0.ts${NO_TRACK}`)),
  'GET videos/*/*/subtitles/#/stream.': row('user', c => `/Videos/${c.film}/${c.film}/Subtitles/99/Stream.vtt`, FOR_ALL),
  'GET videos/*/*/subtitles/#/#/stream.': row('user', c => `/Videos/${c.film}/${c.film}/Subtitles/99/0/Stream.vtt`, FOR_ALL),
  // 404 on Jellyfin, which has no such call.
  'GET peebee/report': row('user', '/Peebee/Report', { jellyfin: 'anyone' }),
  'POST peebee/report': row('user', '/Peebee/Report', { jellyfin: 'anyone' }),
  'POST peebee/report/preview': row('user', '/Peebee/Report/Preview', { jellyfin: 'anyone' }),
  'GET peebee/protocol': row('admin', '/Peebee/Protocol', { jellyfin: 'anyone' }),
  'POST peebee/protocol': row('admin', '/Peebee/Protocol', { jellyfin: 'anyone' }),
  'POST peebee/ticket': row('user', '/Peebee/Ticket', { jellyfin: 'anyone' }),
  'POST peebee/report/settings': row('admin', '/Peebee/Report/Settings', { jellyfin: 'anyone' }),
  'GET peebee/videos/*/key': row('user', c => `/Peebee/Videos/${c.film}/Key?at=0`, { jellyfin: 'anyone' }),
  'GET videos/*/trickplay/#/': row('user', video('/Trickplay/320/tiles.m3u8')),
  'DELETE videos/activeencodings': row('user', '/Videos/ActiveEncodings?playSessionId=access&deviceId=access'),

  // The addresses of older apps, which `apps.update` turns into those above.
  'GET users/*/views': row('user', mine('/Views')),
  'GET users/*/items': row('user', mine('/Items')),
  'GET users/*/items/*/userdata': row('user', c => `/Users/${c.me}/Items/${c.film}/UserData`),
  'POST users/*/items/*/userdata': row('user', c => `/Users/${c.me}/Items/${c.film}/UserData`),
  'GET users/*/suggestions': row('user', mine('/Suggestions')),
  'GET users/*/items/latest': row('user', mine('/Items/Latest')),
  'GET users/*/items/resume': row('user', mine('/Items/Resume')),
  'GET users/*/items/*': row('user', c => `/Users/${c.me}/Items/${c.film}`),
  'POST users/*/configuration': row('user', mine('/Configuration')),
  'POST users/*/playeditems/*': row('user', c => `/Users/${c.me}/PlayedItems/${c.film}`),
  'DELETE users/*/playeditems/*': row('user', c => `/Users/${c.me}/PlayedItems/${c.film}`),
  'POST users/*/favoriteitems/*': row('user', c => `/Users/${c.me}/FavoriteItems/${c.film}`),
  'DELETE users/*/favoriteitems/*': row('user', c => `/Users/${c.me}/FavoriteItems/${c.film}`),

  'GET users/*': row('account', mine(''), { ...FOR_USERS, talks: true }),
  'POST users/password': row('account', c => `/Users/Password?userId=${c.me}`, EMPTY),
  'POST users/*/password': row('account', mine('/Password'), EMPTY),

  // Without this, real Jellyfin opens its setup again, to everybody (DIFF-741).
  'POST system/configuration': row('admin', '/System/Configuration', { body: () => ({ IsStartupWizardCompleted: true }) }),
  'POST system/configuration/metadata': row('admin', '/System/Configuration/metadata'),
  'POST system/configuration/xbmcmetadata': row('admin', '/System/Configuration/xbmcmetadata'),
  'POST system/configuration/encoding': row('admin', '/System/Configuration/encoding'),
  'POST system/configuration/network': row('admin', '/System/Configuration/network'),
  'POST system/configuration/branding': row('admin', '/System/Configuration/branding'),
  'GET system/configuration/metadataoptions/default': row('admin', '/System/Configuration/MetadataOptions/Default'),
  'GET system/info/storage': row('admin', '/System/Info/Storage'),
  'GET system/activitylog/entries': row('admin', '/System/ActivityLog/Entries'),
  'GET system/logs': row('admin', '/System/Logs'),
  'GET system/logs/log': row('admin', '/System/Logs/Log?name=none.log'),
  'GET devices': row('admin', '/Devices'),
  'GET devices/info': row('admin', '/Devices/Info?id=none'),
  'GET devices/options': row('admin', '/Devices/Options?id=none'),
  'POST devices/options': row('admin', '/Devices/Options?id=none'),
  'DELETE devices': row('admin', '/Devices?id=none'),
  'GET auth/keys': row('admin', '/Auth/Keys'),
  'POST auth/keys': row('admin', '/Auth/Keys'),
  'DELETE auth/keys/*': row('admin', c => `/Auth/Keys/${c.none}`),
  'GET auth/providers': row('admin', '/Auth/Providers'),
  'GET auth/passwordresetproviders': row('admin', '/Auth/PasswordResetProviders'),
  'GET scheduledtasks': row('admin', '/ScheduledTasks'),
  'GET scheduledtasks/*': row('admin', c => `/ScheduledTasks/${c.none}`),
  'POST scheduledtasks/*/triggers': row('admin', c => `/ScheduledTasks/${c.none}/Triggers`),
  'POST scheduledtasks/running/*': row('admin', c => `/ScheduledTasks/Running/${c.none}`),
  'DELETE scheduledtasks/running/*': row('admin', c => `/ScheduledTasks/Running/${c.none}`),
  'GET plugins': row('admin', '/Plugins'),
  'GET plugins/*/configuration': row('admin', c => `/Plugins/${c.none}/Configuration`),
  'POST plugins/*/configuration': row('admin', c => `/Plugins/${c.none}/Configuration`),
  'POST plugins/*/manifest': row('admin', c => `/Plugins/${c.none}/Manifest`),
  'GET packages': row('admin', '/Packages'),
  'GET repositories': row('admin', '/Repositories'),
  'GET web/configurationpages': row('admin', '/web/ConfigurationPages'),
  'GET users': row('admin', '/Users', { ...FOR_USERS, talks: true }),
  'POST users/new': row('admin', '/Users/New'),
  'GET userimage': row('anyone', c => `/UserImage?userId=${c.me}`),
  'GET users/*/images/primary': row('anyone', mine('/Images/Primary')),
  'GET users/*/images/primary/#': row('anyone', mine('/Images/Primary/0')),
  'POST userimage': row('account', c => `/UserImage?userId=${c.me}`),
  'POST users/*/images/primary': row('account', mine('/Images/Primary')),
  'POST users/*/images/primary/#': row('account', mine('/Images/Primary/0')),
  'DELETE userimage': row('account', c => `/UserImage?userId=${c.me}`),
  'DELETE users/*/images/primary': row('account', mine('/Images/Primary')),
  'DELETE users/*/images/primary/#': row('account', mine('/Images/Primary/0')),
  'DELETE users/*': row('admin', c => `/Users/${c.none}`),
  'POST users/*/policy': row('admin', c => `/Users/${c.none}/Policy`),
  'GET library/virtualfolders': row('admin', '/Library/VirtualFolders'),
  'POST library/virtualfolders': row('admin', '/Library/VirtualFolders'),
  'DELETE library/virtualfolders': row('admin', '/Library/VirtualFolders?name=no-such-library'),
  'POST library/virtualfolders/name': row('admin', '/Library/VirtualFolders/Name?name=no-such-library&newName=x'),
  'POST library/virtualfolders/paths': row('admin', '/Library/VirtualFolders/Paths'),
  'DELETE library/virtualfolders/paths': row('admin', '/Library/VirtualFolders/Paths?name=no-such-library&path=/x'),
  'POST library/virtualfolders/paths/update': row('admin', '/Library/VirtualFolders/Paths/Update'),
  'POST library/virtualfolders/libraryoptions': row('admin', '/Library/VirtualFolders/LibraryOptions'),
  'GET library/physicalpaths': row('admin', '/Library/PhysicalPaths'),
  'GET library/mediafolders': row('admin', '/Library/MediaFolders'),
  'GET libraries/availableoptions': row('user', '/Libraries/AvailableOptions?libraryContentType=movies'),
  'POST items/*': row('admin', c => `/Items/${c.none}`),
  'POST items/*/refresh': row('admin', c => `/Items/${c.none}/Refresh`),
  'GET items/*/metadataeditor': row('admin', film('/MetadataEditor')),
  'GET localization/parentalratings': row('user', '/Localization/ParentalRatings'),
  'POST library/refresh': row('admin', '/Library/Refresh'),
  'POST library/media/updated': row('user', '/Library/Media/Updated'),
  'POST items/*/images/primary': row('admin', film('/Images/Primary')),
  'POST items/*/images/primary/#': row('admin', film('/Images/Primary/0')),
  'DELETE items/*/images/primary': row('admin', c => `/Items/${c.none}/Images/Primary`),
  'DELETE items/*/images/primary/#': row('admin', c => `/Items/${c.none}/Images/Primary/0`),
  'GET items/*/images': row('user', film('/Images')),
  'POST items/*/images/backdrop': row('admin', film('/Images/Backdrop')),
  'POST items/*/images/backdrop/#': row('admin', film('/Images/Backdrop/0')),
  'DELETE items/*/images/backdrop': row('admin', c => `/Items/${c.none}/Images/Backdrop`),
  'DELETE items/*/images/backdrop/#': row('admin', c => `/Items/${c.none}/Images/Backdrop/0`),
  'POST items/*/images/backdrop/#/index': row('admin', film('/Images/Backdrop/0/Index?newIndex=0')),
  'POST items/*/images/primary/#/index': row('admin', film('/Images/Primary/0/Index?newIndex=0')),
  'POST items/*/images/logo/#/index': row('admin', film('/Images/Logo/0/Index?newIndex=0')),
  'POST items/*/images/thumb/#/index': row('admin', film('/Images/Thumb/0/Index?newIndex=0')),
  'POST items/*/images/banner/#/index': row('admin', film('/Images/Banner/0/Index?newIndex=0')),
  'POST items/*/images/art/#/index': row('admin', film('/Images/Art/0/Index?newIndex=0')),
  'POST items/*/images/disc/#/index': row('admin', film('/Images/Disc/0/Index?newIndex=0')),
  'POST items/*/images/logo': row('admin', film('/Images/Logo')),
  'POST items/*/images/logo/#': row('admin', film('/Images/Logo/0')),
  'DELETE items/*/images/logo': row('admin', c => `/Items/${c.none}/Images/Logo`),
  'DELETE items/*/images/logo/#': row('admin', c => `/Items/${c.none}/Images/Logo/0`),
  'POST items/*/images/thumb': row('admin', film('/Images/Thumb')),
  'POST items/*/images/thumb/#': row('admin', film('/Images/Thumb/0')),
  'DELETE items/*/images/thumb': row('admin', c => `/Items/${c.none}/Images/Thumb`),
  'DELETE items/*/images/thumb/#': row('admin', c => `/Items/${c.none}/Images/Thumb/0`),
  'POST items/*/images/banner': row('admin', film('/Images/Banner')),
  'POST items/*/images/banner/#': row('admin', film('/Images/Banner/0')),
  'DELETE items/*/images/banner': row('admin', c => `/Items/${c.none}/Images/Banner`),
  'DELETE items/*/images/banner/#': row('admin', c => `/Items/${c.none}/Images/Banner/0`),
  'POST items/*/images/art': row('admin', film('/Images/Art')),
  'POST items/*/images/art/#': row('admin', film('/Images/Art/0')),
  'DELETE items/*/images/art': row('admin', c => `/Items/${c.none}/Images/Art`),
  'DELETE items/*/images/art/#': row('admin', c => `/Items/${c.none}/Images/Art/0`),
  'POST items/*/images/disc': row('admin', film('/Images/Disc')),
  'POST items/*/images/disc/#': row('admin', film('/Images/Disc/0')),
  'DELETE items/*/images/disc': row('admin', c => `/Items/${c.none}/Images/Disc`),
  'DELETE items/*/images/disc/#': row('admin', c => `/Items/${c.none}/Images/Disc/0`),
  'GET environment/drives': row('admin', '/Environment/Drives'),
  'GET environment/defaultdirectorybrowser': row('admin', '/Environment/DefaultDirectoryBrowser'),
  'GET environment/directorycontents': row('admin', '/Environment/DirectoryContents?path=/no-such-folder'),
  'GET environment/parentpath': row('admin', '/Environment/ParentPath?path=/a/b'),
  'POST environment/validatepath': row('admin', '/Environment/ValidatePath'),

  // Last, because it ends the sign-ins that the others need.
  'GET backup': row('admin', '/Backup'),
  'GET backup/manifest': row('admin', '/Backup/Manifest?path=none'),
  'POST backup/create': row('admin', '/Backup/Create', { body: () => 'no' }),
  'POST backup/restore': row('admin', '/Backup/Restore', { body: () => ({ ArchiveFileName: 'none' }) }),
  'POST system/restart': row('admin', '/System/Restart', { dry: true }),
  'POST system/shutdown': row('admin', '/System/Shutdown', { dry: true }),
  'POST clientlog/document': row('user', '/ClientLog/Document'),
  'POST sessions/logout': row('user', '/Sessions/Logout'),
}

/// What is wrong between the calls that the server's code names and the rows above.
export function unlisted(folder) {
  const bad = [], named = new Set()
  for (const { name: f } of readdirSync(folder, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith('.blood') && !e.name.endsWith('_tests.blood'))) {
    // Tests name calls that needn't exist.
    const code = readFileSync(join(folder, f), 'utf8').replace(/^test "[^]*?^\}/gm, '')
    // An area names a call as `"GET items/*"`: a method, and a path in lower case.
    for (const [, call] of code.matchAll(/"((?:GET|POST|DELETE) [a-z][^"A-Z\s\\$]*)"/g)) {
      named.add(call)
      if (!CALLS[call]) bad.push(`server/${f}: "${call}" has no row in e2e/access.mjs that says who may make it`)
    }
    // Or it looks at the first part of the path.
    for (const [, part] of code.matchAll(/(?:parts\[0\]|\bfirst)\.eq_ignore_ascii_case\("([a-z]+)"\)/g)) {
      const calls = Object.keys(CALLS).filter(c => c.split(' ')[1].split('/')[0] === part)
      if (!calls.length) bad.push(`server/${f}: calls under /${part} have no row in e2e/access.mjs that says who may make them`)
      for (const c of calls) named.add(c)
    }
    // Or, in apps.blood, it is an older address for another call.
    if (f === 'apps.blood') for (const [, rest] of code.matchAll(/^ +"([a-z*/]+)" => "[a-z*/]+"$/gm)) {
      const calls = Object.keys(CALLS).filter(c => c.endsWith(` users/*/${rest}`))
      if (!calls.length) bad.push(`server/${f}: the older address users/*/${rest} has no row in e2e/access.mjs that says who may make it`)
      for (const c of calls) named.add(c)
    }
  }
  // `items` and all below it is one line there, and `GET ` is no path at all.
  for (const call of Object.keys(CALLS)) if (!named.has(call) && !/ users\/\*\/items\b/.test(call) && call !== 'GET ') bad.push(`e2e/access.mjs: no code in server/ names "${call}"`)
  return bad
}

/// What `call` should answer to someone: 401, 403, or `in` for anything else.
///   who     stranger, user or admin
///   other   whether it is about another user
export function verdict(call, who, other = false, jellyfin = false) {
  const may = (jellyfin && CALLS[call].jellyfin) || CALLS[call].who
  if (may === 'anyone') return 'in'
  if (may === 'setup' || who === 'stranger') return 401
  if (may === 'signed') return 'in'
  if (may === 'user') return other && !(jellyfin && who === 'admin') ? 403 : 'in'
  if (may === 'account') return other && who !== 'admin' ? 403 : 'in'
  return who === 'admin' ? 'in' : 403
}
