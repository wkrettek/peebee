import AVKit
import UIKit

func subtitleFrame(safe: CGRect, video: CGRect, size: CGSize) -> CGRect {
    let bottom = safe.maxY - 96
    var y = bottom - size.height
    if safe.height > safe.width && !video.isEmpty {
        y = min(y, video.maxY + 8)
    }
    return CGRect(x: safe.midX - size.width / 2, y: max(safe.minY, y), width: size.width, height: size.height)
}

func subtitleText(_ strings: [NSAttributedString]) -> String {
    var seen = Set<String>()
    return strings.flatMap { $0.string.components(separatedBy: .newlines) }
        .map { $0.trimmingCharacters(in: .whitespaces) }
        .filter { !$0.isEmpty && seen.insert($0).inserted }.joined(separator: "\n")
}

final class SubtitleOverlay: UIView, UIGestureRecognizerDelegate {
    private weak var player: AVPlayerViewController?
    private let label = UILabel()
    weak var nextCard: UIView? { didSet { setNeedsLayout() } }
    private let button = UIButton(type: .system)
    private lazy var tap = UITapGestureRecognizer(target: self, action: #selector(touched))
    private var watches: [NSKeyValueObservation] = []
    private weak var item: AVPlayerItem?
    private var selectionWatch: NSObjectProtocol?
    private var group: AVMediaSelectionGroup?
    private var native: AVMediaSelectionOption?
    private var names: [String] = []
    private var selected = -1
    private var picture = false
    private var restoring: Any?
    private var controls = false
    private var select: ((Int?) -> Void)?

    func attach(to player: AVPlayerViewController, select: @escaping (Int?) -> Void) {
        guard let overlay = player.contentOverlayView else { return }
        self.player = player
        self.select = select
        frame = overlay.bounds
        autoresizingMask = [.flexibleWidth, .flexibleHeight]
        isUserInteractionEnabled = false
        overlay.addSubview(self)

        label.numberOfLines = 0
        label.textAlignment = .center
        label.lineBreakMode = .byWordWrapping
        label.font = .systemFont(ofSize: 20, weight: .semibold)
        label.textColor = .white
        label.backgroundColor = UIColor.black.withAlphaComponent(0.68)
        label.layer.cornerRadius = 4
        label.clipsToBounds = true
        addSubview(label)
        watches = [
            player.observe(\.videoBounds) { [weak self] _, _ in self?.setNeedsLayout() },
            player.observe(\.player?.currentItem, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor in await self?.watchItem() }
            },
            player.observe(\.player?.rate) { [weak self] _, _ in
                Task { @MainActor in if self?.controls == true { self?.showControls(true) } }
            },
        ]

        // AVKit's content overlay is noninteractive. Keep the menu above the transport.
        button.accessibilityIdentifier = "PeebeeSubtitles"
        button.accessibilityLabel = "Subtitles"
        button.showsMenuAsPrimaryAction = true
        button.tintColor = .white
        #if compiler(>=6.2)
        if #available(iOS 26, *) {
            button.configuration = .glass()
            button.configuration?.cornerStyle = .capsule
        }
        #endif
        if button.configuration == nil {
            button.backgroundColor = UIColor.darkGray.withAlphaComponent(0.65)
            button.layer.cornerRadius = 22
        }
        player.view.addSubview(button)
        tap.cancelsTouchesInView = false
        tap.delegate = self
        player.view.addGestureRecognizer(tap)
        updateMenu()
        showControls(true)
    }

    func detach() {
        watches = []
        stopWatching()
        names = []
        restoring = nil
        picture = false
        selected = -1
        select = nil
        player?.view.removeGestureRecognizer(tap)
        player = nil
        showControls(false)
        button.removeFromSuperview()
        button.menu = nil
        label.text = nil
        removeFromSuperview()
    }

    func caption(_ line: String) {
        if native == nil { display(line) }
    }

    private func display(_ line: String) {
        label.text = line
        setNeedsLayout()
    }

    func tracks(_ names: [String], selected: Int, picture: Bool) {
        self.picture = picture
        self.names = names
        self.selected = selected
        if selected >= 0 { clearNative() }
        updateMenu()
    }

    private func clearNative() {
        restoring = nil
        guard native != nil, let group else { return }
        native = nil
        item?.select(nil, in: group)
        caption("")
    }

    private func updateMenu() {
        guard let player, !names.isEmpty else {
            button.menu = nil
            button.isHidden = true
            return
        }
        var actions = (["Off"] + names).enumerated().map { offset, name in
            let index = offset - 1
            return UIAction(title: name, state: native == nil && index == selected ? .on : .off) { [weak self, weak player] _ in
                guard let self, let player, player === self.player else { return }
                if index < 0 || selected == index { clearNative(); updateMenu() }
                select?(index)
            }
        }
        if let native {
            actions.append(UIAction(title: "iOS · \(native.displayName)", attributes: .disabled, state: .on) { _ in })
        }
        button.menu = UIMenu(title: "Subtitles", children: actions)
        button.setImage(UIImage(systemName: native == nil && selected < 0 ? "captions.bubble" : "captions.bubble.fill"), for: .normal)
        button.accessibilityValue = native?.displayName ?? (names.indices.contains(selected) ? names[selected] : "Off")
        button.isHidden = !controls
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        if let nextCard, touch.view?.isDescendant(of: nextCard) == true { return false }
        return !(touch.view is UIControl) && touch.view?.isDescendant(of: button) != true
    }

    // iOS has no transport visibility callback. Follow surface taps and the playback timeout.
    @objc private func touched() { showControls(!controls) }
    @objc private func hideControls() { showControls(false) }

    private func showControls(_ shown: Bool) {
        NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(hideControls), object: nil)
        controls = shown
        button.isHidden = !shown || button.menu == nil
        if shown, let rate = player?.player?.rate, rate != 0, !UIAccessibility.isVoiceOverRunning {
            perform(#selector(hideControls), with: nil, afterDelay: 2.5)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let player else { return }
        let safe = player.view.safeAreaLayoutGuide.layoutFrame
        button.frame = CGRect(x: safe.minX + 21, y: safe.minY + 64, width: 44, height: 44)
        let room = CGSize(width: max(0, safe.width - 32), height: safe.height)
        let size = label.sizeThatFits(room)
        var frame = subtitleFrame(safe: safe, video: player.videoBounds, size: size)
        if let card = nextCard?.frame, card.intersects(frame) {
            frame.origin.y = max(safe.minY, card.minY - size.height - 8)
        }
        label.frame = convert(frame, from: player.view)
    }
}

// Film suppresses AVPlayer's second rendering. Use the same label when someone
// explicitly chooses an embedded track or transcription in AVKit.
extension SubtitleOverlay: AVPlayerItemLegibleOutputPushDelegate {
    private func stopWatching() {
        if let selectionWatch { NotificationCenter.default.removeObserver(selectionWatch) }
        selectionWatch = nil
        if native != nil { display("") }
        native = nil
        group = nil
        item = nil
    }

    private func watchItem() async {
        let current = player?.player?.currentItem
        guard item !== current else { return }
        if let native { restoring = native.propertyList() }
        stopWatching()
        updateMenu()
        guard let current else { return }
        item = current
        guard let group = try? await current.asset.loadMediaSelectionGroup(for: .legible), item === current else { return }
        self.group = group
        if let restoring {
            self.restoring = nil
            current.select(group.mediaSelectionOption(withPropertyList: restoring), in: group)
        } else if !names.isEmpty { current.select(nil, in: group) }
        let output = current.outputs.first { $0 is AVPlayerItemLegibleOutput } as? AVPlayerItemLegibleOutput
        output?.setDelegate(self, queue: .main)
        selectionWatch = NotificationCenter.default.addObserver(forName: AVPlayerItem.mediaSelectionDidChangeNotification,
                                                                object: current, queue: .main) { [weak self] _ in
            self?.selectionChanged()
        }
        selectionChanged()
    }

    private func selectionChanged() {
        guard let group, let item, item === player?.player?.currentItem else { return }
        let option = item.currentMediaSelection.selectedMediaOption(in: group)
        guard option != native else { return }
        native = option
        display("")
        if native != nil { select?(nil) }
        updateMenu()
    }

    func legibleOutput(_ output: AVPlayerItemLegibleOutput, didOutputAttributedStrings strings: [NSAttributedString],
                       nativeSampleBuffers: [Any], forItemTime time: CMTime) {
        guard native != nil, player?.player?.currentItem?.outputs.contains(output) == true else { return }
        if !picture { display(subtitleText(strings)) }
    }

    func outputSequenceWasFlushed(_ output: AVPlayerItemOutput) {
        guard native != nil, player?.player?.currentItem?.outputs.contains(output) == true else { return }
        display("")
    }
}
