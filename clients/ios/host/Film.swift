// Plays films as the app asks, and says where they are. The app draws the controls over it.
import AVFoundation
import UIKit
import VideoToolbox

final class Film: UIView {
    /// `FILM` in app/player.blood.
    static let slot: UInt32 = 2_000_000_000
    var hear: (Any) -> Void = { _ in }

    private let player = AVPlayer()
    private var watches: [NSKeyValueObservation] = []
    private var ended: NSObjectProtocol?, clock: Any?, bell: Any?
    private var on = false, over = false, start = 0.0

    override class var layerClass: AnyClass { AVPlayerLayer.self }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        backgroundColor = .black
        (layer as! AVPlayerLayer).player = player
        player.allowsExternalPlayback = true // AirPlay
        watches = [player.observe(\.timeControlStatus) { [weak self] _, _ in DispatchQueue.main.async { self?.say() } }]
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 4), queue: .main) { [weak self] _ in
            if let self, self.player.timeControlStatus == .playing { self.say() }
        }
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
            ]]],
            // Request text tracks separately so the player can position them.
            "SubtitleProfiles": ["vtt", "ass", "ssa"].map { ["Format": $0, "Method": "External"] },
        ]
    }

    func play(_ url: String, at: Double, going: Bool) {
        stop()
        guard let url = URL(string: url) else { return hear(["Media": ["now": "Failed", "at": at]]) }
        // Films are heard even when the phone is set to silent.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        try? AVAudioSession.sharedInstance().setActive(true)
        on = true
        over = false
        start = at
        let item = AVPlayerItem(url: url)
        watches.append(item.observe(\.status) { [weak self] item, _ in
            DispatchQueue.main.async { if item.status == .failed { self?.tell("Failed") } else { self?.say() } }
        })
        ended = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            self?.over = true
            self?.say()
        }
        player.replaceCurrentItem(with: item)
        if at > 0 { seek(to: at) }
        if going { player.play() }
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
        on = false
        drop(&bell)
        if let ended { NotificationCenter.default.removeObserver(ended) }
        ended = nil
        watches.removeSubrange(1...)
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
        if over { return tell("Ended") }
        switch player.timeControlStatus {
        case .playing: tell("Playing")
        case .waitingToPlayAtSpecifiedRate: tell("Waiting")
        default: tell("Paused")
        }
    }
}
