// Plays films for both sets of controls and reports the shared playback position.
import AVFoundation
import Network
import UIKit

final class Film: UIView {
    weak var system: SystemPlayer?
    weak var subtitle: SubtitleOverlay?
    struct Audio {
        let sound, count, ordinal: Int

        init(_ d: [String: Any]) {
            sound = d["sound"] as? Int ?? -1
            count = d["audioCount"] as? Int ?? 0
            ordinal = d["audioOrdinal"] as? Int ?? -1
        }

        @MainActor func select(in item: AVPlayerItem) async -> Bool {
            await FilmAudio.select(sound, in: item, audioCount: count, audioOrdinal: ordinal)
        }
    }
    private var choosingAudio = false
    private var pendingAudio: Audio?
    private var startupVolume: Float?
    private var playWhenVisible = false
    private var seekID = 0
    private var target: Double?
    private(set) var player = AVPlayer()
    private(set) var picture = AVPlayerLayer()
    private var priming: NSKeyValueObservation?
    private let network = NWPathMonitor()
    private struct Preparation {
        let url: URL, ranges: VideoRanges?
        var item: AVPlayerItem
        var streamAt: Double?
        var remux: Remux?
        var playlist: Playlist?

        @MainActor func prime(at: Double) {
            if let playlist, let segment = playlist.segment(at: at) { playlist.waiting = remux?.start(segment) }
        }
    }
    private var prepared: Preparation?
    private var resolving: Task<Void, Never>?
    private var dwell: Task<Void, Never>?
    private var opening: (at: Double, going: Bool, audio: Audio)?
    private var speculative: Remux?, starting: Remux?
    private var reading: (url: URL, ranges: VideoRanges?, playlist: Playlist?, going: Bool, audio: Audio)?
    private var pending: AVPlayerLayer?
    private var pendingWatches: [NSKeyValueObservation] = []
    private var seeking = false, lead = 0.0
    private var buffering: DispatchWorkItem?
    private var watches: [NSKeyValueObservation] = []
    private var endings: [NSObjectProtocol] = [], clock: Any?, bell: Any?
    private var on = false, over = false, start = 0.0

    var preparing: Bool { !on && prepared != nil }
    var wantsPlayback: Bool { opening?.going ?? (playWhenVisible || player.timeControlStatus != .paused) }
    var displayable: Bool { picture.isReadyForDisplay || system?.inPicture == true || player.isExternalPlaybackActive }
    var position: Double { opening?.at ?? (displayable ? now : start) }

    override func layoutSubviews() {
        super.layoutSubviews()
        picture.frame = bounds
        pending?.frame = bounds
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        backgroundColor = .black
        picture.player = player
        layer.addSublayer(picture)
        network.pathUpdateHandler = { [weak self] _ in self?.updatePreload() }
        network.start(queue: .main)
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.didBecomeActiveNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(updatePreload), name: name, object: nil)
        }
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

    private static func item(_ asset: AVAsset) -> AVPlayerItem {
        let item = FilmItem(asset: asset)
        // Peebee draws text subtitles. The server draws picture subtitles into the video.
        let captions = AVPlayerItemLegibleOutput()
        captions.suppressesPlayerRendering = true
        item.add(captions)
        return item
    }

    private var airPlay: Bool {
        AVAudioSession.sharedInstance().currentRoute.outputs.contains { $0.portType == .airPlay }
    }

    @objc private func updatePreload() {
        guard let prepared else { return }
        let allowed = mayBuffer(prepared.url)
        if let ranges = prepared.ranges { return ranges.allowPreload(allowed) }
        guard let at = prepared.streamAt else { return }
        if !allowed || airPlay {
            dwell?.cancel()
            dwell = nil
            if opening == nil {
                resolving?.cancel()
                resolving = nil
            }
            if !on && player.currentItem === prepared.item {
                priming = nil
                player.replaceCurrentItem(with: nil)
                finishPreload()
            }
            return
        }
        if let remux = prepared.remux, prepared.playlist == nil { return resolve(remux, prepared.item) }
        guard !on, player.currentItem !== prepared.item, dwell == nil else { return }
        guard let remux = prepared.remux else { return buffer(prepared.item, at: at) }
        // A brief visit to a card shouldn't start a server job. Play skips the wait.
        dwell = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            guard let self, self.prepared?.item === prepared.item else { return }
            self.dwell = nil
            guard !self.on, self.mayBuffer(prepared.url), !self.airPlay else { return }
            self.speculative = remux
            prepared.prime(at: at)
            self.buffer(prepared.item, at: at)
        }
    }

    private func mayBuffer(_ url: URL) -> Bool {
        guard UIApplication.shared.applicationState != .background else { return false }
        #if targetEnvironment(simulator)
        if url.host == "127.0.0.1" || url.host == "::1" { return true }
        #endif
        let path = network.currentPath
        return path.status == .satisfied && !path.isExpensive && !path.isConstrained &&
            (path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet))
    }

    func prepare(_ address: String, at: Double, hls: Bool, tag: String, size: Int64, container: String, remux: Remux?) {
        unprepare()
        guard let url = URL(string: address) else { return }
        let allowed = mayBuffer(url)
        let ranges = tag.isEmpty ? nil : VideoRanges(url: url, tag: tag, size: size, container: container)
        let asset = ranges?.asset ?? AVURLAsset(url: url)
        let item = Self.item(asset)
        prepared = Preparation(url: url, ranges: ranges, item: item)
        if !on { try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback) }
        if let ranges {
            ranges.allowPreload(allowed)
            if !on {
                Task { [weak self] in
                    let duration = try? await asset.load(.duration)
                    guard let self, self.prepared?.item === item, !self.on else { return }
                    ranges.prepare(item, at: at, duration: duration?.seconds ?? 0)
                    self.buffer(item, at: at)
                }
                return
            }
        }
        if hls, !airPlay, let remux {
            prepared?.streamAt = at
            prepared?.remux = remux
            updatePreload()
        } else if hls {
            Task { [weak self] in
                _ = try? await asset.load(.duration)
                #if compiler(>=6.2)
                guard #available(iOS 26, *), let variants = try? await asset.load(.variants),
                      variants.count == 1, let query = URLComponents(url: variants[0].url, resolvingAgainstBaseURL: true)?.queryItems,
                      query.contains(URLQueryItem(name: "PeebeePreload", value: "1")),
                      let self, self.prepared?.item === item else { return }
                self.prepared?.streamAt = at
                self.updatePreload()
                #endif
            }
        } else if allowed {
            Task { _ = try? await asset.load(.isPlayable) }
        }
    }

    private func resolve(_ remux: Remux, _ item: AVPlayerItem) {
        guard resolving == nil else { return }
        resolving = Task { [weak self] in
            let media = await remux.playlist()
            guard !Task.isCancelled, let self, self.prepared?.item === item else { return }
            var playlist: Playlist?
            if let media, !self.airPlay { playlist = await remux.load(media) }
            guard !Task.isCancelled, let ready = self.prepared, ready.item === item else { return }
            self.resolving = nil
            if let playlist, !self.airPlay {
                self.prepared?.item = Self.item(playlist.asset)
                self.prepared?.playlist = playlist
            } else {
                if let media, !self.airPlay { self.prepared?.item = Self.item(AVURLAsset(url: media)) }
                self.prepared?.remux = nil
                self.prepared?.streamAt = nil
            }
            if let opening = self.opening {
                self.opening = nil
                self.startPlayback(ready.url, at: opening.at, going: opening.going, audio: opening.audio)
            } else { self.updatePreload() }
        }
    }

    private func buffer(_ item: AVPlayerItem, at: Double) {
        item.preferredForwardBufferDuration = speculative == nil ? 10 : 3
        player.replaceCurrentItem(with: item)
        start = at
        if at > 0 { seek(to: at) }
        priming = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            DispatchQueue.main.async { self?.prime(item) }
        }
    }

    private func prime(_ item: AVPlayerItem) {
        guard priming != nil, prepared?.item === item, player.currentItem === item, !on else { return }
        if item.status == .failed { priming = nil; return finishPreload() }
        guard target == nil, player.rate == 0, player.status == .readyToPlay, item.status == .readyToPlay else { return }
        priming = nil
        player.preroll(atRate: player.defaultRate) { [weak self, weak item] _ in
            DispatchQueue.main.async {
                guard let self, let item, self.prepared?.item === item, self.player.currentItem === item, !self.on else { return }
                self.finishPreload()
            }
        }
    }

    private func finishPreload() {
        speculative?.finish()
        speculative = nil
    }

    func unprepare() {
        dwell?.cancel()
        dwell = nil
        resolving?.cancel()
        resolving = nil
        opening = nil
        priming = nil
        if !on { target = nil; player.replaceCurrentItem(with: nil) }
        prepared?.ranges?.cancel()
        prepared?.item.asset.cancelLoading()
        prepared = nil
        finishPreload()
    }

    func play(_ address: String, at: Double, going: Bool, audio: Audio, remux: Remux? = nil) {
        guard let url = URL(string: address) else {
            stop()
            return Host.shared.hear(["Media": ["now": "Failed", "at": at]])
        }
        let failed = prepared?.url == url && prepared?.item.status == .failed
        if prepared?.url != url || failed || airPlay && (prepared?.ranges != nil || prepared?.remux != nil) {
            if prepared?.url == url { speculative = nil }
            unprepare()
        }
        if prepared == nil, !failed, !airPlay, let remux {
            prepare(address, at: at, hls: true, tag: "", size: 0, container: "", remux: remux)
        }
        if let ready = prepared, let remux = ready.remux, ready.playlist == nil {
            opening = (at, going, audio)
            return resolve(remux, ready.item)
        }
        startPlayback(url, at: at, going: going, audio: audio)
    }

    private func startPlayback(_ url: URL, at: Double, going: Bool, audio: Audio) {
        dwell?.cancel()
        dwell = nil
        speculative = nil
        priming = nil
        let ready = prepared
        prepared = nil
        let item = ready?.item ?? Self.item(AVURLAsset(url: url))
        item.preferredForwardBufferDuration = 0
        if player.currentItem !== item {
            // AirPlay and a failed cache read reopen the same file during a switch.
            stop(keepingStage: reading?.url == url)
            ready?.prime(at: at)
            player.replaceCurrentItem(with: item)
        }
        starting = ready?.remux
        if let ready, ready.ranges != nil || ready.playlist != nil {
            reading = (url, ready.ranges, ready.playlist, going, audio)
            ready.ranges?.play()
        }
        if at != start { seek(to: at) }
        // AVPlayer activates the session when playback starts.
        if ready == nil { try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback) }
        // Resolve the file's audio before starting its clock.
        choosingAudio = audio.sound >= 0
        playWhenVisible = going && (picture.isReadyForDisplay || choosingAudio)
        startupVolume = player.volume
        player.volume = 0
        watch(item, audio: audio)
        if going && !playWhenVisible { player.playImmediately(atRate: player.defaultRate) }
        if playWhenVisible { say() }
    }

    private func watch(_ item: AVPlayerItem, audio: Audio? = nil) {
        subtitle?.follow(picture)
        system?.follow(self)
        on = true
        over = false
        player.allowsExternalPlayback = true
        (item as? FilmItem)?.seekChanged = { [weak self, weak item] done in
            guard let self, let item, self.player.currentItem === item else { return }
            // Resume on the requested segment if there is enough video left in it.
            if done, self.player.timeControlStatus == .waitingToPlayAtSpecifiedRate,
               item.loadedTimeRanges.contains(where: { $0.timeRangeValue.containsTime(self.time(self.now + 0.5)) }) {
                self.player.playImmediately(atRate: self.player.rate)
            }
            self.say()
        }
        watches = [
            picture.observe(\.isReadyForDisplay) { [weak self] _, _ in
                DispatchQueue.main.async { if self?.player.currentItem === item { self?.say() } }
            },
            player.observe(\.timeControlStatus) { [weak self] _, _ in
                DispatchQueue.main.async { if self?.player.currentItem === item { self?.say() } }
            },
            item.observe(\.presentationSize, options: [.initial, .new]) { [weak self] item, _ in
                DispatchQueue.main.async {
                    let size = item.presentationSize
                    guard self?.player.currentItem === item, size.width > 0, size.height > 0 else { return }
                    Host.shared.hear(["VideoAspect": ["ratio": size.width / size.height]])
                }
            },
            item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
                guard item.status != .unknown else { return }
                DispatchQueue.main.async {
                    guard self?.player.currentItem === item else { return }
                    if item.status == .failed { self?.tell("Failed") }
                    else if item.status == .readyToPlay, let self {
                        if self.choosingAudio, let audio {
                            Task {
                                let ok = await audio.select(in: item)
                                guard self.player.currentItem === item else { return }
                                self.choosingAudio = false
                                guard ok else { return self.tell("Failed") }
                                if self.playWhenVisible && !self.picture.isReadyForDisplay {
                                    self.playWhenVisible = false
                                    self.player.playImmediately(atRate: self.player.defaultRate)
                                }
                                self.say()
                            }
                        } else { self.say() }
                    }
                }
            }
        ]
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] _ in
            if let self, self.player.currentItem === item, self.player.timeControlStatus == .playing { self.say() }
        }
        endings = [
            // An AirPlay receiver needs the server URL for both files and playlists.
            NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
                guard let self, self.player.currentItem === item, let reading = self.reading, self.airPlay else { return }
                self.play(reading.url.absoluteString, at: self.now, going: reading.going, audio: reading.audio)
            },
            // A second jump while paused or buffering has no periodic clock update.
            NotificationCenter.default.addObserver(forName: AVPlayerItem.timeJumpedNotification, object: item, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, self.player.currentItem === item, self.system?.controller != nil else { return }
                    if self.player.timeControlStatus == .paused { self.say() }
                    else if self.player.timeControlStatus == .waitingToPlayAtSpecifiedRate, self.system?.controller?.showingWait == true {
                        self.tell("Waiting")
                    }
                }
            },
            NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
                guard self?.player.currentItem === item else { return }
                self?.over = true
                self?.say()
            },
            // A lost connection stops the player but leaves the item ready to play.
            NotificationCenter.default.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
                guard self?.player.currentItem === item else { return }
                self?.tell("Failed")
            }
        ]
    }

    // Decode behind the current picture. Only the visible player owns the audio and playback clock.
    func stage(_ address: String, audio: Audio) {
        unstage()
        guard on, let url = URL(string: address) else { return Host.shared.hear(["Staged": ["ok": false]]) }
        let item = Self.item(AVURLAsset(url: url))
        let next = AVPlayer(playerItem: item)
        next.allowsExternalPlayback = false
        next.isMuted = true
        // Before it loads, or the server would start converting from the beginning.
        next.seek(to: time(now), toleranceBefore: .zero, toleranceAfter: .zero)
        let view = AVPlayerLayer(player: next)
        pending = view
        pendingAudio = audio.sound >= 0 ? audio : nil
        view.frame = bounds
        layer.insertSublayer(view, below: picture)
        pendingWatches = [
            item.observe(\.status, options: [.initial, .new]) { [weak self, weak view] _, _ in
                DispatchQueue.main.async { if let view { self?.catchUp(view) } }
            },
            view.observe(\.isReadyForDisplay) { [weak self] view, _ in
                DispatchQueue.main.async { self?.catchUp(view) }
            },
            item.observe(\.loadedTimeRanges) { [weak self, weak view] _, _ in
                DispatchQueue.main.async { if let view { self?.catchUp(view) } }
            }
        ]
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self, weak view] in
            guard let self, let view, self.stillPending(view) else { return }
            self.unstage()
            Host.shared.hear("StageTimedOut")
        }
    }

    private func stillPending(_ view: AVPlayerLayer) -> Bool {
        guard pending === view else { return false }
        Host.shared.flushPlayback()
        return pending === view
    }

    private func catchUp(_ view: AVPlayerLayer) {
        guard stillPending(view), let next = view.player, let item = next.currentItem else { return }
        if item.status == .failed { return reject() }
        guard item.status == .readyToPlay, !seeking else { return }
        if let audio = pendingAudio {
            seeking = true
            Task {
                let ok = await audio.select(in: item)
                guard stillPending(view) else { return }
                pendingAudio = nil
                seeking = false
                if ok { catchUp(view) } else { reject() }
            }
            return
        }
        let position = now
        let drift = position - item.currentTime().seconds
        let playing = player.timeControlStatus == .playing && player.rate > 0
        if playing && drift < -0.08 && -drift <= lead + 0.01 {
            seeking = true
            DispatchQueue.main.asyncAfter(deadline: .now() - (drift + 0.04) / Double(player.rate)) { [weak self] in
                guard let self, self.pending === view else { return }
                self.seeking = false
                self.catchUp(view)
            }
            return
        }
        if abs(drift) > 0.08 {
            // Let loading reach the clock. A seek past what is loaded makes the server start converting again.
            let loaded = item.loadedTimeRanges.contains { $0.timeRangeValue.containsTime(time(position + 2)) }
            if playing && !loaded && drift > 0 && drift < 30 { return }
            seeking = true
            // Aim ahead of a moving clock by what the last seek took, then let it catch up.
            lead = !playing ? 0 : lead > 0 && drift < 5 ? max(lead + drift, 0.25) : 0.25
            next.seek(to: time(position + lead), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] done in
                DispatchQueue.main.async {
                    guard let self, self.stillPending(view) else { return }
                    self.seeking = false
                    if done { self.catchUp(view) } else { self.reject() }
                }
            }
            return
        }
        guard view.isReadyForDisplay else { return }
        let rate = playWhenVisible ? player.defaultRate : player.rate
        next.defaultRate = player.defaultRate
        pending = nil
        pendingWatches.removeAll()
        stop()
        picture.removeFromSuperlayer()
        picture = view
        player = next
        start = position
        if rate != 0 { next.playImmediately(atRate: rate) }
        watch(item)
        next.isMuted = false
        Host.shared.hear(["Staged": ["ok": true]])
    }

    private func reject() {
        unstage()
        Host.shared.hear(["Staged": ["ok": false]])
    }

    func unstage() {
        pendingWatches.removeAll()
        pending?.removeFromSuperlayer()
        pending?.player = nil
        pendingAudio = nil
        pending = nil
        seeking = false
        lead = 0
    }

    func setSpeed(_ rate: Float) {
        player.defaultRate = rate
        if player.rate != 0 { player.rate = rate }
    }

    func pause() {
        if opening != nil { opening?.going = false; return }
        playWhenVisible = false
        reading?.going = false
        clearWait()
        player.pause()
        system?.controller?.progress(position, playing: false)
    }

    func resume() {
        if opening != nil { opening?.going = true; return }
        reading?.going = true
        playWhenVisible = choosingAudio
        if choosingAudio { say() } else { player.play() }
    }

    func seek(to at: Double) {
        if opening != nil { opening?.at = at; return }
        if on { starting?.cancelStart() }
        start = at
        over = false
        drop(&bell)
        guard let item = player.currentItem else { return }
        seekID += 1
        let id = seekID
        target = at
        system?.controller?.progress(at, playing: wantsPlayback)
        player.seek(to: time(at), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.player.currentItem === item, self.seekID == id else { return }
                self.target = nil
                self.prime(item)
                self.say()
            }
        }
    }

    func alert(at: Double) {
        drop(&bell)
        guard let item = player.currentItem, at > now else { return say() }
        bell = player.addBoundaryTimeObserver(forTimes: [NSValue(time: time(at))], queue: .main) { [weak self] in
            guard let self, self.player.currentItem === item else { return }
            self.drop(&self.bell)
            self.say()
        }
    }

    func stop(keepingStage: Bool = false) {
        if opening != nil { unprepare() }
        if !keepingStage { unstage() }
        on = false
        target = nil
        start = 0
        choosingAudio = false
        clearWait()
        playWhenVisible = false
        reading?.ranges?.cancel()
        reading = nil
        drop(&clock)
        drop(&bell)
        endings.forEach(NotificationCenter.default.removeObserver)
        endings.removeAll()
        watches.removeAll()
        player.pause()
        player.replaceCurrentItem(with: nil)
        if keepingStage { starting?.cancelStart() } else { starting?.finish() }
        starting = nil
        if let startupVolume { player.volume = startupVolume }
        startupVolume = nil
    }

    private func time(_ s: Double) -> CMTime { CMTime(seconds: s, preferredTimescale: 1000) }
    private func drop(_ observer: inout Any?) {
        if let o = observer { player.removeTimeObserver(o) }
        observer = nil
    }

    /// Until the film is open, its position is where it was asked to begin.
    var now: Double {
        if let target { return target }
        guard let item = player.currentItem, item.status == .readyToPlay else { return start }
        let s = item.currentTime().seconds
        return s.isFinite ? s : start
    }

    private func tell(_ what: String) {
        guard on else { return }
        let at = now
        if what == "Playing" { starting?.cancelStart(); starting = nil }
        if what == "Failed" { clearWait() }
        if what == "Failed", let reading {
            // Retry the server URL before asking for conversion.
            return play(reading.url.absoluteString, at: at, going: reading.going, audio: reading.audio)
        }
        if player.currentItem?.status == .readyToPlay, what == "Playing" || what == "Paused" {
            start = at
            reading?.going = what == "Playing"
        }
        let range = player.currentItem?.loadedTimeRanges.first { $0.timeRangeValue.containsTime(time(at)) }
        let end = range?.timeRangeValue.end.seconds ?? 0
        system?.controller?.progress(position, playing: wantsPlayback)
        Host.shared.media(what, at: at, buffered: end)
    }

    private func clearWait() {
        buffering?.cancel()
        buffering = nil
    }

    private func say() {
        guard on, let item = player.currentItem, item.status != .failed else { return }
        let visible = picture.isReadyForDisplay
        let local = system?.inPicture != true && !player.isExternalPlaybackActive
        if !choosingAudio, let startupVolume, visible || !local, wantsPlayback {
            self.startupVolume = nil
            player.volume = startupVolume
            if playWhenVisible {
                playWhenVisible = false
                player.playImmediately(atRate: player.defaultRate)
            } else if player.timeControlStatus == .waitingToPlayAtSpecifiedRate {
                player.playImmediately(atRate: player.rate)
            }
        }
        let playing = player.timeControlStatus == .playing
        let jumping = target != nil || (item as? FilmItem)?.pending == true
        let stopped = !visible && local && item.timebase.map(CMTimebaseGetEffectiveRate) == 0
        let stalled = player.timeControlStatus == .waitingToPlayAtSpecifiedRate || playing && (jumping || stopped)
        system?.controller?.waitForVideo(!over && (!displayable || jumping || playWhenVisible || stalled))
        if !over && (playWhenVisible || stalled) {
            system?.controller?.progress(position, playing: true)
            guard buffering == nil else { return }
            let work = DispatchWorkItem { [weak self] in
                guard let self, self.player.currentItem === item, self.playWhenVisible || self.player.rate != 0 else { return }
                self.tell("Waiting")
                // Some prepared items need a moving clock to display a frame.
                if self.playWhenVisible && !self.choosingAudio {
                    self.playWhenVisible = false
                    self.player.playImmediately(atRate: self.player.defaultRate)
                }
            }
            buffering = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
            return
        }
        clearWait()
        if over { return tell("Ended") }
        if jumping { return }
        if !visible && local && playing && UIApplication.shared.applicationState == .active {
            if startupVolume == nil {
                startupVolume = player.volume
                player.volume = 0
            }
            return tell("NoPicture")
        }
        tell(playing ? "Playing" : "Paused")
    }
}

// Sample-accurate HLS seeks can download several previous segments. Allow 1 ms after the target.
private final class FilmItem: AVPlayerItem {
    @MainActor var seekChanged: ((Bool) -> Void)?
    @MainActor private var seeks = 0
    @MainActor var pending: Bool { seeks > 0 }

    override func seek(to time: CMTime, toleranceBefore before: CMTime, toleranceAfter after: CMTime,
                       completionHandler: (@Sendable (Bool) -> Void)? = nil) {
        let exact = status == .readyToPlay && before == .zero && after == .zero
        DispatchQueue.main.async {
            self.seeks += 1
            self.seekChanged?(false)
        }
        super.seek(to: time, toleranceBefore: before, toleranceAfter: exact ? CMTime(value: 1, timescale: 1000) : after) { done in
            completionHandler?(done)
            DispatchQueue.main.async {
                self.seeks -= 1
                if !self.pending { self.seekChanged?(done) }
            }
        }
    }
}
