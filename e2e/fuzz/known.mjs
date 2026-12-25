// What compare.mjs leaves out, each with its reason. A difference on purpose names its DIFF row in SPEC.md.

/// Fields that differ between any two servers.
export const IGNORED = new Set(['ServerId', 'Etag', 'ETag', 'DateCreated', 'DateLastMediaAdded', 'LastPlayedDate', 'PlaySessionId', 'ImageTags', 'ImageBlurHashes', 'ParentPrimaryImageTag', 'SeriesPrimaryImageTag', 'PrimaryImageTag', 'Key', 'TraceId', 'traceId', 'DateLastSaved'])

/// Calls that aren't compared: not answered yet, about the server itself, or left out of 0.1.0.
export const SKIP = [/^\/(LiveTv|Plugins|Packages|Channels|Repositories|web|SyncPlay|Backup|Devices|Auth|QuickConnect|Startup|System|Environment|Branding|Localization|ScheduledTasks|Notifications|Playback|GetUtcTime|socket|UserImage|FallbackFont|Sessions|Library|Libraries|DisplayPreferences|Users|Audio|Artists|Albums|Lyrics|Songs|Playlists|MusicGenres|Search|Movies|Trailers|Years|Collections)/i,
  /InstantMix|RemoteImages|RemoteSearch|Lyrics|\/Images|Download|\/File$|hls|\.m3u8|stream|Attachments|Subtitles|Trickplay|PlaybackInfo|AdditionalParts|MetadataEditor|ExternalIdInfos|ThemeSongs|ThemeVideos|\{(genreName|name)\}|GroupingOptions/i]

/// Differences on purpose. `where` is the place in the answer; `path`, `ask` and `what` narrow it down.
export const KNOWN = [
  // Jellyfin keeps its libraries and playlists in folders of its own, which the API shows here and there.
  { where: /\[\]$/, what: /only Jellyfin: (ManualPlaylistsFolder:Playlists|UserRootFolder[^,;]*|Folder:(Films|Shows)|, )+; only Peebee: -$/ },
  { where: /\.Path$/, what: /\/data\/root\/default\// },
]
