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
  { where: /\.(ParentId|OwnerId|DisplayPreferencesId)$/, what: /"\(id\)"|@Folder/ }, { where: /^\.PrimaryImageAspectRatio|\[\]\.PrimaryImageAspectRatio/, path: /UserViews|CollectionFolder|^\/Items$/ },
  // Kinder: it refuses a value it doesn't know, or an ID of another kind, where we go on without.
  { where: /^status$/, what: /^400 \| 200$/ },
  // Written in another way, or said although nobody asked, which no app minds.
  { where: /\.Container$/, what: /mov,mp4/ }, { where: /\.SortName$/ }, { where: /\.(BackdropImageTags|ProductionLocations)$/, what: /undefined \| \[\]/ }, { where: /\.Trickplay/, what: /^undefined/ },
  { where: /MediaStreams\[\]\.(CodecTag|TimeBase|BitRate|NalLengthSize|RefFrames|ReferenceFrameRate|Score|Localized\w+)$/, what: /undefined$/ },
  { where: /\.(SeriesStudio|ChildCount|Width|Height)$/, what: /undefined/ },
  // Nothing can be deleted through the API yet: #75.
  { where: /\.CanDelete$/ },
  // A season is a number to us, and may have several folders or none.
  { where: /\.Path$/, path: /Season/ },
  // DIFF-1131, DIFF-1132, DIFF-1133 and DIFF-1135.
  { path: /UserViews/, where: /./ }, { path: /Resume/, where: /./, ask: /^(?!.*mediaTypes)/ }, { path: /Suggestions/, where: /./ }, { path: /NextUp/, where: /^\.Items\[\]( order)?$|^\.TotalRecordCount$/ },
  // Without descriptions nothing is like anything else (#78), and what isn't a show has nothing like it as one.
  { path: /Similar$/, where: /./ },
  // The folder above the libraries, which has nothing that the libraries don't say.
  { path: /Items\/Root/, where: /./ },
  // It counts what it then leaves out, or doesn't count when asked not to.
  { where: /^\.TotalRecordCount$/ }, { path: /Resume/, where: /./, ask: /mediaTypes=(?!.*Video)/ },
  // What fits as well as anything else comes in some order.
  { where: /order$/, ask: /searchTerm|sortBy|Latest|nameLessThan|indexNumber|startIndex|limit/i }, { where: /\.(Id|SeriesName|SeriesId|UserData\.\w+)$/, ask: /indexNumber|startIndex|limit/i },
  // Which are the newest twenty depends on whether a show counts once or by its episodes. What isn't a library has nothing new here.
  { path: /Latest/, where: /^\[\]$/ },
  // DIFF-1130. Nothing is known of when anything was aired, and nothing is missing. A season of another show isn't in this one.
  { where: /^\.Items\[\]$/, ask: /isUnaired|isMissing|is4K=false/ }, { path: /Episodes$/, where: /^\.Items\[\]$/, ask: /seasonId/ },
  // Ours only has the years and languages of what was asked for, but of all of it, not only of the top.
  { path: /Items\/Filters/, where: /(Years|Languages)\[\]$/ },
  // Of all libraries at once, ours says more.
  { path: /Items\/Filters|^\/(Genres|Studios)$/, where: /(Genres|Tags|OfficialRatings|Items)\[\]$/, what: /only Jellyfin: -;/ },
  // The shape of a poster, which apps know from the kind. A library's own page, which no app opens.
  { where: /PrimaryImageAspectRatio$/, what: /undefined$/ }, { path: /^\/Items\/@CollectionFolder/, where: /^\.(People|Studios)$|^status$/ }, { where: /\.Overview$/, what: /^"" \| undefined$/ },
  // A studio says less about itself.
  { path: /^\/Studios$/, where: /^\.Items\[\]\.\w+$/, what: /undefined$/ },
  // No app asks for these.
  { path: /^\/Items$/, where: /^\.Items\[\]/, ask: /(min|max)OfficialRating|minCriticRating|albumIds|nameStartsWith=é/ },
  // Whoever may not see something hears that it isn't there, and not that nothing is in it.
  { where: /^status$/, what: /^(200|401) \| 404$/, ask: /@/ },
  // Seasons and episodes in one list that nobody sorted.
  { path: /^\/Items$/, where: /order$|^\.Items\[\]$/, what: /Season:.*Episode:|Episode:.*Season:/ },
  // Kinds, places and languages that nothing has, and a library that isn't there.
  { path: /^\/Items$/, where: /^\.Items\[\]$/, ask: /locationTypes=|hasSubtitles=false.*subtitleLanguages|subtitleLanguages.*hasSubtitles=false/ }, { where: /./, ask: /parentId=0123456789abcdef/ },
  // Libraries are asked for what only films have.
  { path: /^\/Items$/, where: /^\.Items\[\]$/, what: /CollectionFolder/ }, { path: /UserItems\/@CollectionFolder/, where: /./ },
]

/// The same for what is known after changes. `done` is a change that has to be among them.
export const CHANGED = [
  // DIFF-1135, and through `UserData` it sets no date, so nothing comes next.
  { where: /^\.next$/, what: /^"@Episode:.*\| "@Episode:/ }, { where: /^\.next$/, done: /UserData/ }, { where: /^\.resume$/, done: /UserData/ },
  // DIFF-1134: it has two notes about an episode, and forgets the one that came with its season or show.
  { where: /./, done: /UserPlayedItems\/@(Season|Series)/ },
  // It counts being marked again on another day, and a stop without a start, as another time.
  { where: /\.PlayCount$/, done: /datePlayed|Stopped/ },
]

/// The same for lists and what is said about films.
export const LISTED = [
  // It counts a film that is in a list twice once. An empty one is watched there.
  { where: /^\.@[01]\.(ChildCount|UnplayedItemCount)$/ }, { where: /^\.@\d\.Played$/, what: /^true \| false$/ },
  // A list made anew under the name of a deleted one has its ID there. A move beyond the end is none.
  { where: /^\.@[01]$/, what: /\| 404$/, done: /DELETE \/Items\/@/ }, { where: /^\.@[01]\.inside$/, done: /Move\/[2-9]/ },
  // DIFF-5310.
  { where: /Played|Unplayed/, done: /UserPlayedItems\/@\d/ },
  // A place that isn't there is a server fault there. What it sorts by has fewer signs.
  { where: /^status$/, what: /^500 \|.*Move/ }, { where: /\.SortName$/, what: /  / },
  // Films that a change took out may come back there a moment later.
  { where: /^\.@[01]\.inside$/, done: /POST \/Playlists\/@\d \{"Ids"/ },
  // Genres are the same there in any case. Actors come first there. We leave the order that somebody gave.
  { where: /People\[\] order$/ }, { where: /Genres\[\]$/, what: /only Jellyfin: -/ },
]
