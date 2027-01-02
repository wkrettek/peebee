import AVFoundation
import UIKit

func subtitleFrame(safe: CGRect, video: CGRect, size: CGSize) -> CGRect {
    let bottom = safe.maxY - (safe.height < 260 ? 12 : 96)
    var y = bottom - size.height
    if safe.height > safe.width && !video.isEmpty {
        y = min(y, video.maxY + 16)
    }
    return CGRect(x: safe.midX - size.width / 2, y: max(safe.minY, y), width: size.width, height: size.height)
}

func subtitleText(_ strings: some Sequence<String>) -> String {
    var seen = Set<String>()
    let lines = strings.flatMap { $0.components(separatedBy: .newlines) }
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty && seen.insert($0).inserted }
    // A converter can turn each syllable of a karaoke line into a separate cue.
    return lines.joined(separator: lines.count > 3 ? " " : "\n")
}

final class SubtitleOverlay: UIView {
    private let ass = AssOverlay()
    private let upper = UILabel(), lower = UILabel()
    private var text = "", topLines = 0
    private var nativeText: String?
    private var styled = false
    private var videoWatch: NSKeyValueObservation?
    private weak var picture: AVPlayerLayer?
    weak var nextCard: UIView? { didSet { setNeedsLayout() } }
    var nativeControls = false { didSet { display() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(ass)
        for label in [upper, lower] {
            label.numberOfLines = 3
            label.textAlignment = .center
            label.lineBreakMode = .byWordWrapping
            label.font = .systemFont(ofSize: 20, weight: .semibold)
            label.textColor = .white
            label.shadowColor = UIColor.black.withAlphaComponent(0.9)
            label.shadowOffset = CGSize(width: 0, height: 1)
            label.backgroundColor = UIColor.black.withAlphaComponent(0.64)
            label.layer.cornerRadius = 5
            label.clipsToBounds = true
            addSubview(label)
        }
    }

    required init?(coder: NSCoder) { nil }

    func follow(_ layer: AVPlayerLayer) {
        if let player = layer.player { ass.follow(player) }
        guard picture !== layer else { return }
        picture = layer
        videoWatch = layer.observe(\.videoRect, options: [.initial, .new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.setNeedsLayout() }
        }
    }

    func script(_ text: String, player: AVPlayer, ready: @escaping (Bool) -> Void) {
        styled = !text.isEmpty
        display()
        guard styled else { return ass.clear() }
        ass.load(Data(text.utf8), player: player) { [weak self] ok in
            self?.styled = ok
            self?.display()
            ready(ok)
        }
    }

    func clear() {
        ass.clear()
        text = ""
        nativeText = nil
        topLines = 0
        styled = false
        nativeControls = false
        nextCard = nil
    }

    func caption(_ line: String, upper: Int, size: Int) {
        text = line
        topLines = upper
        ass.fontScale = Double(size) / 100
        for label in [self.upper, lower] {
            label.font = .systemFont(ofSize: 20 * CGFloat(size) / 100, weight: .semibold)
        }
        display()
    }

    func native(_ line: String?) {
        nativeText = line
        display()
    }

    private func display() {
        ass.isHidden = nativeText != nil
        let plain = nativeControls && !styled ? text : ""
        let lines = plain.components(separatedBy: .newlines)
        let count = min(max(topLines, 0), lines.count)
        upper.text = nativeText == nil ? subtitleText(lines.prefix(count)) : ""
        lower.text = nativeText ?? subtitleText(lines.dropFirst(count))
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let safe = safeAreaLayoutGuide.layoutFrame
        let video = picture?.videoRect ?? .zero
        ass.frame = video
        let room = CGSize(width: max(0, safe.width - 40), height: max(0, (safe.height - (safe.height < 260 ? 24 : 120)) / 2))
        for label in [lower, upper] {
            label.isHidden = label.text?.isEmpty != false
            if label.isHidden { continue }
            let fit = label.sizeThatFits(room)
            let size = CGSize(width: min(ceil(fit.width) + 16, room.width + 16),
                              height: min(ceil(fit.height) + 6, room.height))
            var frame = subtitleFrame(safe: safe, video: video, size: size)
            if label === upper {
                frame.origin.y = max(safe.minY + 12, video.minY + 8)
            }
            if let card = nextCard, let view = card.superview {
                let box = convert(card.frame, from: view)
                if box.intersects(frame) { frame.origin.y = max(safe.minY, box.minY - size.height - 8) }
            }
            label.frame = frame.integral
        }
    }
}
