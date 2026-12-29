// Plays films for both sets of controls and reports the shared playback position.
import AVFoundation
import Network
import UIKit
import VideoToolbox

final class Film: UIView {
    /// `FILM` in app/player.blood.
    static let slot: UInt32 = 2_000_000_000
    var hear: (Any) -> Void = { _ in }

    weak var system: SystemPlayer? { didSet { system?.controller?.player = player } }
    private(set) var player = AVPlayer() { didSet { system?.controller?.player = player } }
    private var picture = AVPlayerLayer()
    private var priming: NSKeyValueObservation?
    private let network = NWPathMonitor()
    private var prepared: (url: URL, item: AVPlayerItem, ranges: VideoRanges?, streamAt: Double?)?
    private var reading: (url: URL, ranges: VideoRanges, going: Bool)?
    private var pending: AVPlayerLayer?
    private var pendingWatches: [NSKeyValueObservation] = []
    private var seeking = false, lead = 0.0
    private var buffering: DispatchWorkItem?
    private var watches: [NSKeyValueObservation] = []
    private var endings: [NSObjectProtocol] = [], clock: Any?, bell: Any?
    private var on = false, over = false, start = 0.0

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

    /// What an iPhone decodes, as Jellyfin's DeviceProfile. HEVC and Dolby sound have been in every one since iOS 17.
    static func abilities() -> [String: Any] {
        let video = "h264,hevc" + (VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1) ? ",av1" : "")
        let audio = "aac,ac3,eac3"
        func stream(_ container: String, _ codecs: String) -> [String: String] {
            ["Container": container, "Type": "Video", "Protocol": "hls", "Context": "Streaming",
             "VideoCodec": codecs, "AudioCodec": audio, "MaxAudioChannels": "6"]
        }
        return [
            "Name": "Peebee iOS",
            "DirectPlayProfiles": [["Container": "mp4,m4v,mov", "Type": "Video", "VideoCodec": video, "AudioCodec": audio + ",mp3,flac,alac"]],
            // Jellyfin uses the first profile for forced conversion. Keep H.264 as the fallback.
            "TranscodingProfiles": [stream("ts", "h264"), stream("mp4", video)],
            "CodecProfiles": [["Type": "Video", "Codec": "h264", "Conditions": [
                ["Condition": "LessThanEqual", "Property": "VideoLevel", "Value": "52", "IsRequired": false],
                ["Condition": "LessThanEqual", "Property": "VideoBitDepth", "Value": "8", "IsRequired": false],
            ]], ["Type": "VideoAudio", "Conditions": [
                ["Condition": "Equals", "Property": "IsSecondaryAudio", "Value": "false", "IsRequired": false],
            ]]],
            // Request text tracks separately so the player can position them.
            "SubtitleProfiles": ["vtt", "ass", "ssa"].map { ["Format": $0, "Method": "External"] },
        ]
    }

    private static func item(_ asset: AVAsset) -> AVPlayerItem {
        let item = AVPlayerItem(asset: asset)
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
        guard !on, let at = prepared.streamAt else { return }
        if allowed && player.currentItem !== prepared.item {
            buffer(prepared.item, at: at)
        } else if !allowed && player.currentItem === prepared.item {
            priming = nil
            player.replaceCurrentItem(with: nil)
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

    func prepare(_ address: String, at: Double, hls: Bool, tag: String, size: Int64, container: String) {
        unprepare()
        guard let url = URL(string: address) else { return }
        let allowed = mayBuffer(url)
        let ranges = !hls && !tag.isEmpty && size > 0 && ["mp4", "m4v", "mov"].contains(container.lowercased())
            ? VideoRanges(url: url, tag: tag, size: size, container: container) : nil
        let asset = ranges?.asset ?? AVURLAsset(url: url)
        let item = Self.item(asset)
        prepared = (url, item, ranges, nil)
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
        if hls {
            Task { [weak self] in
                _ = try? await asset.load(.duration)
                // Even a remux can process the whole film. Only preload when the server opts in.
                guard #available(iOS 26, *), let variants = try? await asset.load(.variants),
                      variants.count == 1, let query = URLComponents(url: variants[0].url, resolvingAgainstBaseURL: true)?.queryItems,
                      query.contains(URLQueryItem(name: "PeebeePreload", value: "1")),
                      let self, self.prepared?.item === item else { return }
                self.prepared?.streamAt = at
                self.updatePreload()
            }
        } else if allowed {
            Task { _ = try? await asset.load(.isPlayable) }
        }
    }

    private func buffer(_ item: AVPlayerItem, at: Double) {
        item.preferredForwardBufferDuration = 10
        player.replaceCurrentItem(with: item)
        start = at
        if at > 0 { player.seek(to: time(at), toleranceBefore: .zero, toleranceAfter: .zero) }
        priming = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            DispatchQueue.main.async {
                guard let self, self.prepared?.item === item, self.player.currentItem === item, !self.on, self.player.rate == 0,
                      self.player.status == .readyToPlay, item.status == .readyToPlay else { return }
                self.priming = nil
                self.player.preroll(atRate: self.player.defaultRate) { _ in }
            }
        }
    }

    func unprepare() {
        priming = nil
        if !on { player.replaceCurrentItem(with: nil) }
        prepared?.ranges?.cancel()
        prepared?.item.asset.cancelLoading()
        prepared = nil
    }

    func play(_ address: String, at: Double, going: Bool) {
        guard let url = URL(string: address) else {
            stop()
            return hear(["Media": ["now": "Failed", "at": at]])
        }
        if prepared?.url != url || prepared?.item.status == .failed || (prepared?.ranges != nil && airPlay) {
            unprepare()
        }
        priming = nil
        let ready = prepared
        prepared = nil
        let item = ready?.item ?? Self.item(AVURLAsset(url: url))
        item.preferredForwardBufferDuration = 0
        if player.currentItem !== item {
            stop()
            player.replaceCurrentItem(with: item)
            start = 0
        }
        if let ranges = ready?.ranges {
            reading = (url, ranges, going)
            ranges.play()
        }
        if at != start { seek(to: at) }
        // AVPlayer activates the session when playback starts.
        if ready == nil { try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback) }
        watch(item)
        guard going else { return }
        // An early playImmediately can still wait for a second HLS segment.
        watches.append(picture.observe(\.isReadyForDisplay) { [weak self] layer, _ in
            DispatchQueue.main.async {
                guard layer.isReadyForDisplay, let player = self?.player, player.currentItem === item,
                      player.timeControlStatus == .waitingToPlayAtSpecifiedRate else { return }
                player.playImmediately(atRate: player.rate)
            }
        })
        player.playImmediately(atRate: player.defaultRate)
    }

    private func watch(_ item: AVPlayerItem) {
        on = true
        over = false
        player.allowsExternalPlayback = true
        watches = [
            player.observe(\.timeControlStatus) { [weak self] player, _ in
                DispatchQueue.main.async { if self?.player === player { self?.say() } }
            },
            item.observe(\.presentationSize, options: [.initial, .new]) { [weak self] item, _ in
                DispatchQueue.main.async {
                    let size = item.presentationSize
                    guard self?.player.currentItem === item, size.width > 0, size.height > 0 else { return }
                    self?.hear(["VideoAspect": ["ratio": size.width / size.height]])
                }
            },
            item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
                DispatchQueue.main.async {
                    guard self?.player.currentItem === item else { return }
                    if item.status == .failed { self?.tell("Failed") }
                    else if item.status == .readyToPlay { self?.say() }
                }
            }
        ]
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] _ in
            if let self, self.player.timeControlStatus == .playing { self.say() }
        }
        endings = [
            // An AirPlay receiver can open the server URL but not the phone's cached asset.
            NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in
                guard let self, let reading = self.reading, self.airPlay else { return }
                self.play(reading.url.absoluteString, at: self.now, going: reading.going)
            },
            // Scrubbing in AVKit while paused does not advance our periodic clock.
            NotificationCenter.default.addObserver(forName: AVPlayerItem.timeJumpedNotification, object: item, queue: .main) { [weak self] _ in
                if let self, self.player.currentItem === item, self.system != nil, self.player.timeControlStatus == .paused { self.say() }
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
    func stage(_ address: String) {
        unstage()
        guard on, let url = URL(string: address) else { return hear(["Staged": ["ok": false]]) }
        let item = Self.item(AVURLAsset(url: url))
        let next = AVPlayer(playerItem: item)
        next.allowsExternalPlayback = false
        next.isMuted = true
        // Before it loads, or the server would start converting from the beginning.
        next.seek(to: time(now), toleranceBefore: .zero, toleranceAfter: .zero)
        let view = AVPlayerLayer(player: next)
        pending = view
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
            guard let self, let view, self.pending === view else { return }
            self.unstage()
            self.hear("StageTimedOut")
        }
    }

    private func catchUp(_ view: AVPlayerLayer) {
        guard pending === view, let next = view.player, let item = next.currentItem else { return }
        if item.status == .failed { return reject() }
        guard item.status == .readyToPlay, !seeking else { return }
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
                    guard let self, self.pending === view else { return }
                    self.seeking = false
                    if done { self.catchUp(view) } else { self.reject() }
                }
            }
            return
        }
        guard view.isReadyForDisplay else { return }
        let rate = player.rate
        next.defaultRate = player.defaultRate
        pending = nil
        pendingWatches.removeAll()
        stop()
        picture.removeFromSuperlayer()
        picture = view
        player = next
        start = position
        watch(item)
        next.isMuted = false
        if rate != 0 { next.playImmediately(atRate: rate) }
        hear(["Staged": ["ok": true]])
    }

    private func reject() {
        unstage()
        hear(["Staged": ["ok": false]])
    }

    func unstage() {
        pendingWatches.removeAll()
        pending?.removeFromSuperlayer()
        pending?.player = nil
        pending = nil
        seeking = false
        lead = 0
    }

    func setSpeed(_ rate: Float) {
        player.defaultRate = rate
        if player.rate != 0 { player.rate = rate }
    }

    func pause() { reading?.going = false; player.pause() }
    func resume() { reading?.going = true; player.play() }

    func seek(to at: Double) {
        start = at
        over = false
        drop(&bell)
        player.seek(to: time(at), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] done in
            DispatchQueue.main.async { if done { self?.say() } }
        }
    }

    func alert(at: Double) {
        drop(&bell)
        guard at > now else { return say() }
        bell = player.addBoundaryTimeObserver(forTimes: [NSValue(time: time(at))], queue: .main) { [weak self] in
            guard let self else { return }
            self.drop(&self.bell)
            self.say()
        }
    }

    func stop() {
        unstage()
        on = false
        reading?.ranges.cancel()
        reading = nil
        buffering?.cancel()
        buffering = nil
        drop(&clock)
        drop(&bell)
        endings.forEach(NotificationCenter.default.removeObserver)
        endings.removeAll()
        watches.removeAll()
        player.pause()
        player.replaceCurrentItem(with: nil)
    }

    private func time(_ s: Double) -> CMTime { CMTime(seconds: s, preferredTimescale: 1000) }
    private func drop(_ observer: inout Any?) {
        if let o = observer { player.removeTimeObserver(o) }
        observer = nil
    }

    /// Until the film is open, its position is where it was asked to begin.
    private var now: Double {
        guard let item = player.currentItem, item.status == .readyToPlay else { return start }
        let s = item.currentTime().seconds
        return s.isFinite ? s : start
    }

    private func tell(_ what: String) {
        guard on else { return }
        let at = now
        if what == "Failed", let reading {
            // Retry the original file before asking the server to convert it.
            return play(reading.url.absoluteString, at: at, going: reading.going)
        }
        if reading != nil, player.currentItem?.status == .readyToPlay {
            start = at
            if what == "Playing" || what == "Paused" { reading?.going = what == "Playing" }
        }
        let range = player.currentItem?.loadedTimeRanges.first { $0.timeRangeValue.containsTime(time(at)) }
        let end = range?.timeRangeValue.end.seconds ?? 0
        hear(["Buffered": ["end": end.isFinite ? end : 0]])
        hear(["Media": ["now": what, "at": at]])
    }
    private func say() {
        // AVPlayer can briefly report waiting even when the replacement frame is visible.
        if !over && player.timeControlStatus == .waitingToPlayAtSpecifiedRate {
            guard buffering == nil else { return }
            let work = DispatchWorkItem { [weak self] in
                if self?.player.timeControlStatus == .waitingToPlayAtSpecifiedRate { self?.tell("Waiting") }
            }
            buffering = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
            return
        }
        buffering?.cancel()
        buffering = nil
        if over { return tell("Ended") }
        let visible = system?.controller?.isReadyForDisplay ?? picture.isReadyForDisplay
        if player.timeControlStatus == .playing && !visible && system?.inPicture != true &&
            !player.isExternalPlaybackActive && UIApplication.shared.applicationState == .active {
            return tell("NoPicture")
        }
        tell(player.timeControlStatus == .playing ? "Playing" : "Paused")
    }
}
