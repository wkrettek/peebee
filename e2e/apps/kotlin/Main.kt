// The everyday tasks of an app, with Jellyfin's own Kotlin library, which its Android apps and Findroid use to talk to the
// server. It stops at an answer that isn't as Jellyfin describes it. Run by kotlin.mjs.
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import org.jellyfin.sdk.createJellyfin
import org.jellyfin.sdk.api.client.*
import org.jellyfin.sdk.api.client.extensions.*
import org.jellyfin.sdk.model.*
import org.jellyfin.sdk.model.api.*
import java.time.LocalDateTime
import java.util.UUID

var failed = 0
suspend fun <T> part(name: String, f: suspend () -> T): T? = try { val r = withTimeout(20000) { f() }; println("ok    $name${if (r is Unit) "" else ": " + r.toString().replace("\n", " ").take(110)}"); r } catch (e: Throwable) { failed++; var c: Throwable = e; while (c.cause != null && c.cause !== c) c = c.cause!!; println("FAIL  $name: ${e::class.simpleName}: ${c.message?.replace("\n", " ")?.take(420)}"); null }
fun client(name: String) = createJellyfin { clientInfo = ClientInfo("Everyday", "1.0"); deviceInfo = DeviceInfo(name, name) }

fun main(args: Array<String>) = runBlocking {
    val url = args[0]
    val app = client("phone")
    part("find the server by its address") { app.discovery.getRecommendedServers(url).toList().map { "${it.score} ${it.issues}" } }
    val api = app.createApi(baseUrl = url)
    part("public info") { api.systemApi.getPublicSystemInfo().content.version }
    part("who can sign in") { api.userApi.getPublicUsers().content.size }
    part("branding") { api.brandingApi.getBrandingOptions().content.customCss }
    part("quick connect offered") { api.authenticationApi.getQuickConnectEnabled().content }
    val me = part("sign in") { api.authenticationApi.authenticateUserByName(args[1], args[2]).content.also { api.update(accessToken = it.accessToken) }.user!!.id } ?: return@runBlocking
    part("me") { api.userApi.getCurrentUser().content.name }
    part("system info") { api.systemApi.getSystemInfo().content.id }
    part("capabilities") { api.sessionApi.postFullCapabilities(data = ClientCapabilitiesDto(playableMediaTypes = listOf(MediaType.VIDEO), supportedCommands = listOf(GeneralCommandType.DISPLAY_MESSAGE), supportsMediaControl = true, supportsPersistentIdentifier = true)).status }
    part("preferences") { api.displayPreferenceApi.getDisplayPreferences("usersettings", me, "emby").content.also { api.displayPreferenceApi.updateDisplayPreferences("usersettings", me, "emby", it) }.id }
    part("views") { api.userViewApi.getUserViews().content.items.map { it.name } }
    val all = ItemFields.entries
    for (kind in listOf(BaseItemKind.MOVIE, BaseItemKind.SERIES, BaseItemKind.SEASON, BaseItemKind.EPISODE, BaseItemKind.BOX_SET, BaseItemKind.PLAYLIST, BaseItemKind.MUSIC_ALBUM, BaseItemKind.PERSON)) part("list of $kind, with every field") { api.libraryApi.getItems(recursive = true, includeItemTypes = listOf(kind), fields = all, enableTotalRecordCount = true).content.items.map { it.name } }
    for (s in ItemSortBy.entries) part("sorted by $s") { api.libraryApi.getItems(recursive = true, includeItemTypes = listOf(BaseItemKind.MOVIE), sortBy = listOf(s), sortOrder = listOf(SortOrder.DESCENDING)).content.items.map { it.name?.take(9) } }
    for (f in ItemFilter.entries) part("only $f") { api.libraryApi.getItems(recursive = true, includeItemTypes = listOf(BaseItemKind.MOVIE), filters = listOf(f)).content.items.size }
    val films = api.libraryApi.getItems(recursive = true, includeItemTypes = listOf(BaseItemKind.MOVIE)).content.items
    val film = films.first { it.name!!.startsWith("Long Drift") }; val converted = films.first { it.name!!.startsWith("Deep") }
    part("search") { api.libraryApi.getItems(searchTerm = "tide", recursive = true).content.items.map { it.name } }
    part("search hints") { api.searchApi.getSearchHints(searchTerm = "tide").content.searchHints.map { it.name } }
    part("a film") { api.libraryApi.getItem(film.id).content.mediaSources!![0].container }
    part("similar") { api.libraryApi.getSimilarItems(film.id).content.items.size }
    part("special features") { api.libraryApi.getSpecialFeatures(film.id).content.size }
    part("trailers") { api.libraryApi.getLocalTrailers(film.id).content.size }
    part("intros") { api.libraryApi.getIntros(film.id).content.items.size }
    part("theme") { api.libraryApi.getThemeMedia(film.id).content.themeSongsResult?.totalRecordCount }
    part("ancestors") { api.libraryApi.getAncestors(film.id).content.map { it.type } }
    part("segments") { api.mediaSegmentApi.getItemSegments(film.id).content.items.size }
    part("latest") { api.libraryApi.getLatestMedia(fields = all).content.map { it.name } }
    part("resume") { api.libraryApi.getResumeItems(fields = all).content.items.size }
    part("next up") { api.showApi.getNextUp(fields = all, enableResumable = false).content.items.map { it.name } }
    part("suggestions") { api.suggestionApi.getSuggestions().content.items.size }
    val show = api.libraryApi.getItems(recursive = true, includeItemTypes = listOf(BaseItemKind.SERIES)).content.items[0]
    part("seasons") { api.showApi.getSeasons(show.id, fields = all).content.items.map { it.name } }
    val eps = part("episodes") { api.showApi.getEpisodes(show.id, fields = all).content.items }
    part("episodes from one on") { api.showApi.getEpisodes(show.id, startItemId = eps!![1].id).content.items.size }
    part("upcoming") { api.showApi.getUpcomingEpisodes().content.items.size }
    part("filters") { api.filterApi.getQueryFilters(includeItemTypes = listOf(BaseItemKind.MOVIE)).content.genres?.size }
    part("old filters") { api.filterApi.getQueryFiltersLegacy(includeItemTypes = listOf(BaseItemKind.MOVIE)).content.years }
    part("genres") { api.genreApi.getGenres().content.items.size }; part("people") { api.personApi.getPersons().content.items.size }; part("studios") { api.studioApi.getStudios().content.items.size }; part("artists") { api.artistApi.getArtists().content.items.size }
    part("counts") { api.libraryApi.getItemCounts().content.movieCount }
    val profile = DeviceProfile(name = "phone", maxStreamingBitrate = 3000000, codecProfiles = emptyList(), containerProfiles = emptyList(), directPlayProfiles = listOf(DirectPlayProfile(type = DlnaProfileType.VIDEO, container = "mp4", videoCodec = "h264", audioCodec = "aac")),
        transcodingProfiles = listOf(TranscodingProfile(type = DlnaProfileType.VIDEO, container = "ts", videoCodec = "h264", audioCodec = "aac", protocol = MediaStreamProtocol.HLS, context = EncodingContext.STREAMING, conditions = emptyList())),
        subtitleProfiles = listOf(SubtitleProfile("vtt", SubtitleDeliveryMethod.EXTERNAL), SubtitleProfile("srt", SubtitleDeliveryMethod.EXTERNAL)))
    for (f in listOf(film, converted)) part("how to play ${f.name}") { api.mediaInfoApi.getPostedPlaybackInfo(f.id, PlaybackInfoDto(userId = me, deviceProfile = profile, enableDirectPlay = true, enableDirectStream = true, enableTranscoding = true, autoOpenLiveStream = true)).content.let { i -> i.mediaSources.map { "${it.supportsDirectPlay} ${it.transcodingUrl?.take(40)} ${it.mediaStreams!!.map { s -> "${s.type} ${s.deliveryMethod}" }}" } } }
    part("socket: hears of what is watched") { val heard = async(Dispatchers.Default) { api.webSocket.subscribe(UserDataChangedMessage::class).first().data!!.userDataList!!.size }; delay(1000); api.userDataApi.markPlayedItem(film.id); heard.await().also { api.userDataApi.markUnplayedItem(film.id) } }
    val s = UUID.randomUUID().toString()
    part("start") { api.sessionApi.reportPlaybackStart(PlaybackStartInfo(itemId = film.id, playSessionId = s, canSeek = true, isPaused = false, isMuted = false, playMethod = PlayMethod.DIRECT_PLAY, repeatMode = RepeatMode.REPEAT_NONE, playbackOrder = PlaybackOrder.DEFAULT)).status }
    part("progress") { api.sessionApi.reportPlaybackProgress(PlaybackProgressInfo(itemId = film.id, playSessionId = s, canSeek = true, isPaused = false, isMuted = false, positionTicks = 1000000000, playMethod = PlayMethod.DIRECT_PLAY, repeatMode = RepeatMode.REPEAT_NONE, playbackOrder = PlaybackOrder.DEFAULT)).status }
    part("sessions") { api.sessionApi.getSessions().content.map { it.client + " " + it.nowPlayingItem?.name + " " + it.playState?.positionTicks } }
    part("stop") { api.sessionApi.reportPlaybackStopped(PlaybackStopInfo(itemId = film.id, playSessionId = s, positionTicks = 1000000000, failed = false)).status }
    delay(500); part("resume now") { api.libraryApi.getResumeItems().content.items.map { "${it.name} ${it.userData?.playbackPositionTicks}" } }
    part("favourite") { api.userDataApi.markFavoriteItem(film.id).content.isFavorite.also { api.userDataApi.unmarkFavoriteItem(film.id) } }
    part("a playlist") { val p = api.playlistApi.createPlaylist(CreatePlaylistDto(name = "Kt", ids = listOf(film.id), userId = me, mediaType = MediaType.VIDEO, users = emptyList(), isPublic = false)).content; api.playlistApi.getPlaylistItems(UUID.fromString(p.id.replaceFirst(Regex("^(.{8})(.{4})(.{4})(.{4})(.{12})$"), "$1-$2-$3-$4-$5"))).content.items.size }
    part("the time") { api.systemApi.getUtcTime().content.requestReceptionTime }
    // The library loses one of two messages that come right after each other, from Jellyfin too. The list comes alone.
    part("watch together") { val list = async(Dispatchers.Default) { api.webSocket.subscribe(SyncPlayGroupUpdateMessage::class).map { it.data }.first { it is SyncPlayPlayQueueUpdate } as SyncPlayPlayQueueUpdate }
        delay(1000); api.syncPlayApi.syncPlayCreateGroup(NewGroupRequestDto("Kt")); val groups = api.syncPlayApi.syncPlayGetGroups().content.map { it.participants }; api.syncPlayApi.syncPlaySetNewQueue(PlayRequestDto(playingQueue = listOf(film.id), playingItemPosition = 0, startPositionTicks = 0))
        "$groups ${list.await().data.reason}".also { api.syncPlayApi.syncPlayLeaveGroup() } }
    part("dashboard") { listOf(api.scheduledTaskApi.getTasks().content.size, api.libraryStructureApi.getVirtualFolders().content.size, api.userApi.getUsers().content.size, api.localizationApi.getCultures().content.size, api.localizationApi.getCountries().content.size, api.localizationApi.getParentalRatings().content.size) }
    part("settings") { api.systemApi.getConfiguration().content.serverName }; part("activity") { api.systemApi.getLogEntries().content.items.size }; part("devices") { api.deviceApi.getDevices().content.items.size }; part("logs") { api.systemApi.getServerLogs().content.size }
    part("sign out") { api.sessionApi.reportSessionEnded().status }
    println("$failed failed"); kotlin.system.exitProcess(if (failed > 0) 1 else 0)
}
