// Plays films as the app asks, and says where they are. The app draws the controls over it.
import AVFoundation
import UIKit
import VideoToolbox

final class Film: UIView {
    /// `FILM` in app/player.blood.
    static let slot: UInt32 = 2_000_000_000
    var hear: (Any) -> Void = { _ in }

    private var player = AVPlayer()
    private var picture = AVPlayerLayer()
    private var prepared: AVURLAsset?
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
    }

    @available(*, unavailable) required init?(coder _: NSCoder) { fatalError() }

    /// What an iPhone decodes, as Jellyfin's DeviceProfile. HEVC and Dolby sound have been in every one since iOS 17.
    static func abilities() -> [String: Any] {
        let av1 = VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)
        return [
            "Name": "Peebee iOS",
            "DirectPlayProfiles": [["Container": "mp4,m4v,mov", "Type": "Video", "VideoCodec": "h264,hevc" + (av1 ? ",av1" : ""), "AudioCodec": "aac,mp3,ac3,eac3,flac,alac"]],
            "TranscodingProfiles": [["Container": "ts", "Type": "Video", "Protocol": "hls", "Context": "Streaming", "VideoCodec": "h264", "AudioCodec": "aac", "MaxAudioChannels": "2"]],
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

    func prepare(_ address: String, at: Double, hls: Bool) {
        unprepare()
        guard let url = URL(string: address) else { return }
        let asset = AVURLAsset(url: url)
        prepared = asset
        if !on { try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback) }
        if hls {
            // Duration needs the playlist but no media segments.
            Task { _ = try? await asset.load(.duration) }
        } else if on {
            Task { _ = try? await asset.load(.isPlayable) }
        } else {
            // A direct file can show its first frame before Play, behind the detail page.
            player.replaceCurrentItem(with: Self.item(asset))
            start = at
            if at > 0 { player.seek(to: time(at), toleranceBefore: .zero, toleranceAfter: .zero) }
        }
    }

    func unprepare() {
        if !on { player.replaceCurrentItem(with: nil) }
        prepared?.cancelLoading()
        prepared = nil
    }

    func play(_ address: String, at: Double, going: Bool) {
        guard let url = URL(string: address) else {
            stop()
            return hear(["Media": ["now": "Failed", "at": at]])
        }
        let asset = prepared?.url == url ? prepared : nil
        prepared = nil
        let item: AVPlayerItem
        if let asset, !on, let ready = player.currentItem, ready.asset === asset, ready.status != .failed {
            item = ready
        } else {
            stop()
            item = Self.item(asset ?? AVURLAsset(url: url))
            player.replaceCurrentItem(with: item)
            start = 0
        }
        if at != start { seek(to: at) }
        // Films are heard even when the phone is set to silent.
        if asset == nil { try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback) }
        try? AVAudioSession.sharedInstance().setActive(true)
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
            NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
                self?.over = true
                self?.say()
            },
            // A lost connection stops the player but leaves the item ready to play.
            NotificationCenter.default.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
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

    func pause() { player.pause() }
    func resume() { player.play() }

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
        if player.timeControlStatus == .playing && !picture.isReadyForDisplay &&
            !player.isExternalPlaybackActive && UIApplication.shared.applicationState == .active {
            return tell("NoPicture")
        }
        tell(player.timeControlStatus == .playing ? "Playing" : "Paused")
    }
}
