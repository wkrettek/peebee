import AVFoundation
import UIKit

final class AssOverlay: UIView {
    // Only the worker touches the renderer. A fresh track invalidates old callbacks.
    private final class Track {
        var renderer: AssRenderer?
    }

    private let worker = DispatchQueue(label: "org.peebee.ass", qos: .userInitiated)
    private let picture = UIImageView()
    private var track: Track?
    private var player: AVPlayer?
    private var clock: Any?
    private var rendering = false
    private var pending = false
    var fontScale = 1.0 { didSet { if fontScale != oldValue { refresh() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        clipsToBounds = true
        addSubview(picture)
        registerForTraitChanges([UITraitDisplayScale.self]) { (view: AssOverlay, _) in view.refresh() }
    }

    required init?(coder: NSCoder) { nil }

    deinit {
        if let clock { player?.removeTimeObserver(clock) }
    }

    func load(_ script: Data, player: AVPlayer, ready: @escaping (Bool) -> Void) {
        clear()
        let track = Track()
        self.track = track
        self.player = player
        worker.async { [weak self, weak track] in
            guard let track else { return }
            track.renderer = AssRenderer(script: script)
            let loaded = track.renderer != nil
            DispatchQueue.main.async {
                guard let self, self.track === track, let player = self.player else { return }
                if loaded { self.observe(player) } else { self.clear() }
                ready(loaded)
            }
        }
    }

    func clear() {
        if let clock { player?.removeTimeObserver(clock) }
        clock = nil
        player = nil
        if let track { worker.async { track.renderer = nil } }
        track = nil
        rendering = false
        pending = false
        picture.image = nil
    }

    func follow(_ player: AVPlayer) {
        guard track != nil else { return }
        if self.player !== player {
            if let clock { self.player?.removeTimeObserver(clock) }
            picture.image = nil
            self.player = player
            if clock != nil { observe(player) }
        } else {
            refresh()
        }
    }

    private func observe(_ player: AVPlayer) {
        // AVPlayer also calls this on time jumps, including seeks while paused.
        clock = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 30), queue: .main) { [weak self] _ in
            self?.refresh()
        }
        refresh()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        refresh()
    }

    private func refresh() {
        guard clock != nil, let track, let player, !bounds.isEmpty else { return }
        if rendering { pending = true; return }
        let time = player.currentTime()
        guard time.isNumeric else { picture.image = nil; return }
        let ms = time.convertScale(1000, method: .roundTowardZero).value
        let videoSize = player.currentItem?.presentationSize ?? .zero
        let dots = min(traitCollection.displayScale, 2560 / max(bounds.width, bounds.height))
        let w = max(1, Int32((bounds.width * dots).rounded()))
        let h = max(1, Int32((bounds.height * dots).rounded()))
        let scale = fontScale
        rendering = true
        worker.async { [weak self] in
            guard let renderer = track.renderer else { return }
            renderer.videoSize = videoSize
            _ = renderer.render(at: ms, width: w, height: h, scale: scale)
            let image = renderer.image
            let rect = renderer.rect
            DispatchQueue.main.async {
                guard let self, self.track === track else { return }
                self.rendering = false
                if self.player === player {
                    if self.picture.image?.cgImage !== image {
                        self.picture.image = image.map { UIImage(cgImage: $0) }
                    }
                    if image != nil {
                        self.picture.frame = rect.applying(CGAffineTransform(scaleX: self.bounds.width / CGFloat(w),
                                                                            y: self.bounds.height / CGFloat(h)))
                    }
                }
                if self.pending {
                    self.pending = false
                    self.refresh()
                }
            }
        }
    }
}
