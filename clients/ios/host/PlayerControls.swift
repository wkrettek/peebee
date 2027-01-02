import AVKit
import UIKit

private final class VideoView: UIView {
    override func accessibilityActivate() -> Bool { Host.shared.browseVideo(false) }
}

/// One transport for the server's tracks and the options available on the device.
final class PlayerControls: UIViewController, UIGestureRecognizerDelegate {
    enum Layout { case full, pinned, floating }
    var layout: Layout = .full {
        didSet {
            view.layer.cornerRadius = layout == .floating ? 14 : 0
            view.clipsToBounds = layout == .floating
            chrome.isHidden = layout == .floating
            view.isAccessibilityElement = layout == .floating
            view.accessibilityLabel = layout == .floating ? "Expand video" : nil
            view.accessibilityTraits = layout == .floating ? .button : []
            play.accessibilityCustomActions = layout == .full ? [Host.shared.showDetails] : nil
            view.setNeedsLayout()
            show(true)
        }
    }
    private var corner = CGPoint(x: 1, y: 1)
    private let chrome = UIView()
    private let shade = CAGradientLayer()
    private let heading = UILabel(), elapsed = UILabel(), remaining = UILabel(), notice = UILabel()
    private let slider = UISlider()
    private let progressRed = UIColor(red: 221/255, green: 33/255, blue: 68/255, alpha: 1)
    private let spinner = CAShapeLayer()
    private var delay: DispatchWorkItem?
    private let close = UIButton(type: .system), play = UIButton(type: .system)
    private let expand = UIButton(type: .system)
    private let back = UIButton(type: .system), forward = UIButton(type: .system)
    private let subtitles = OptionButton(type: .system), audio = OptionButton(type: .system)
    private let settings = OptionButton(type: .system), nextEpisode = UIButton(type: .system)
    private let route = AVRoutePickerView()
    let picture = UIButton(type: .system)
    var onPicture: (() -> Void)?
    private let native: NativeSubtitles
    private(set) lazy var options = PlayerOptions(subtitles: subtitles, audio: audio, settings: settings, native: native)
    private weak var film: Film?
    private var hiding: DispatchWorkItem?
    private var started = false
    private var playing = false
    private var visible = true
    private var duration = 0.0
    private var startFrame = CGRect.zero
    private var swipingUp = false
    private lazy var tools = capsule([nextEpisode, audio, subtitles, settings])
    private lazy var routes = capsule([picture, route])
    private lazy var swipe = UIPanGestureRecognizer(target: self, action: #selector(drag))
    private lazy var pan = UIPanGestureRecognizer(target: self, action: #selector(drag))

    init(_ overlay: SubtitleOverlay) {
        native = NativeSubtitles(overlay)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }
    override var prefersStatusBarHidden: Bool { !visible || view.bounds.width > view.bounds.height }
    override var prefersHomeIndicatorAutoHidden: Bool { !visible }
    override func accessibilityPerformEscape() -> Bool {
        if layout == .full { dismissFilm() } else { Host.shared.browseVideo(false) }
        return true
    }

    override func loadView() { view = VideoView() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        view.accessibilityIdentifier = "PeebeeSystemPlayer"
        view.tintColor = .white
        view.addSubview(chrome)
        let dark = UIColor.black.withAlphaComponent(0.64).cgColor
        let clear = UIColor.clear.cgColor
        shade.colors = [dark, clear, clear, dark]
        shade.locations = [0, 0.32, 0.65, 1]
        chrome.layer.addSublayer(shade)

        button(close, "xmark", "Close") { [weak self] in self?.dismissFilm() }
        button(expand, "arrow.up.left.and.arrow.down.right", "Expand video") { Host.shared.browseVideo(false) }
        play.accessibilityCustomActions = [Host.shared.showDetails]
        button(picture, "pip.enter", "Picture in Picture") { [weak self] in self?.onPicture?() }
        picture.isHidden = !AVPictureInPictureController.isPictureInPictureSupported()
        picture.isEnabled = false
        route.prioritizesVideoDevices = true
        route.activeTintColor = .systemOrange
        button(play, "play.fill", "Play") { [weak self] in self?.remote("Toggle") }
        button(back, "gobackward.10", "Back 10 seconds") { [weak self] in self?.skip(-10) }
        button(forward, "goforward.10", "Forward 10 seconds") { [weak self] in self?.skip(10) }
        button(nextEpisode, "forward.end.fill", "Next episode") { Host.shared.hear("NextEpisode") }
        nextEpisode.isHidden = true
        button(subtitles, "captions.bubble", "Subtitles")
        button(audio, "waveform", "Audio")
        button(settings, "slider.horizontal.3", "Playback settings")
        for button in [subtitles, audio, settings] {
            button.onMenu = { [weak self] open in
                guard let self else { return }
                if open { self.hiding?.cancel() } else { self.scheduleHide() }
            }
        }
        options.layout = { [weak self] in self?.view.setNeedsLayout() }
        for button in [close, expand, play, back, forward] {
            let diameter: CGFloat = button === play ? 76 : button === back || button === forward ? 56 : 44
            button.bounds.size = CGSize(width: diameter, height: diameter)
            button.layer.cornerRadius = diameter / 2
            button.backgroundColor = .black.withAlphaComponent(0.45)
            #if compiler(>=6.2)
            if #available(iOS 26, *) {
                button.backgroundColor = .clear
                var config = UIButton.Configuration.glass()
                config.cornerStyle = .capsule
                config.contentInsets = .zero
                button.configuration = config
            }
            #endif
            chrome.addSubview(button)
        }
        for label in [heading, elapsed, remaining] {
            label.textColor = .white
            label.font = label === heading ? .systemFont(ofSize: 17, weight: .semibold) :
                .monospacedDigitSystemFont(ofSize: 13, weight: .medium)
            chrome.addSubview(label)
        }
        remaining.textAlignment = .right
        chrome.addSubview(routes)
        chrome.addSubview(tools)
        slider.accessibilityLabel = "Position"
        slider.minimumTrackTintColor = progressRed
        slider.maximumTrackTintColor = .white.withAlphaComponent(0.34)
        slider.addTarget(self, action: #selector(scrub), for: .valueChanged)
        slider.addTarget(self, action: #selector(seek), for: [.touchUpInside, .touchUpOutside])
        slider.addTarget(self, action: #selector(scheduleHide), for: .touchCancel)
        chrome.addSubview(slider)
        notice.textAlignment = .center
        notice.font = .systemFont(ofSize: 15, weight: .semibold)
        notice.textColor = .white
        notice.backgroundColor = .black.withAlphaComponent(0.76)
        notice.layer.cornerRadius = 14
        notice.clipsToBounds = true
        notice.numberOfLines = 2
        notice.isHidden = true
        view.addSubview(notice)

        spinner.path = UIBezierPath(arcCenter: .zero, radius: 16, startAngle: 0, endAngle: 1.55 * .pi, clockwise: true).cgPath
        spinner.fillColor = nil
        spinner.strokeColor = progressRed.cgColor
        spinner.lineWidth = 3.5
        spinner.lineCap = .round
        spinner.isHidden = true
        view.layer.addSublayer(spinner)

        swipe.maximumNumberOfTouches = 1
        pan.maximumNumberOfTouches = 1
        let tap = UITapGestureRecognizer(target: self, action: #selector(toggle))
        for gesture in [swipe, pan, tap] {
            gesture.delegate = self
            view.addGestureRecognizer(gesture)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(voiceOver),
            name: UIAccessibility.voiceOverStatusDidChangeNotification, object: nil)
    }

    private func button(_ button: UIButton, _ icon: String, _ name: String, action: (() -> Void)? = nil) {
        button.accessibilityLabel = name
        button.tintColor = .white
        let size: CGFloat = button === play ? 32 : (button === back || button === forward) ? 26 : 19
        button.setPreferredSymbolConfiguration(.init(pointSize: size, weight: .semibold), forImageIn: .normal)
        button.setImage(UIImage(systemName: icon), for: .normal)
        if let action { button.addAction(UIAction { _ in action() }, for: .touchUpInside) }
    }

    private func capsule(_ items: [UIView]) -> UIView {
        var effect: UIVisualEffect = UIBlurEffect(style: .systemThinMaterialDark)
        #if compiler(>=6.2)
        if #available(iOS 26, *) { effect = UIGlassEffect(style: .regular) }
        #endif
        let pill = UIVisualEffectView(effect: effect)
        pill.layer.cornerRadius = 22
        pill.clipsToBounds = true
        let row = UIStackView(arrangedSubviews: items)
        row.distribution = .fillEqually
        row.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        row.frame = pill.bounds
        pill.contentView.addSubview(row)
        return pill
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let bounds = view.bounds
        chrome.frame = bounds
        shade.frame = bounds
        let compact = layout != .full
        let safe = view.safeAreaLayoutGuide.layoutFrame.insetBy(dx: compact ? 8 : 16, dy: compact ? 4 : 8)
        for button in [play, back, forward] {
            button.transform = compact ? CGAffineTransform(scaleX: 0.8, y: 0.8) : .identity
        }
        expand.isHidden = !compact || !started
        for item in [routes, tools, heading] { item.isHidden = compact || !started }
        expand.center = CGPoint(x: safe.maxX - 22, y: safe.minY + 22)
        let landscape = bounds.width > bounds.height
        let gap = min(114, safe.width / 3)
        close.center = CGPoint(x: safe.minX + 22, y: safe.minY + 22)
        play.center = CGPoint(x: bounds.midX, y: bounds.midY)
        spinner.position = play.center
        back.center = CGPoint(x: bounds.midX - gap, y: bounds.midY)
        forward.center = CGPoint(x: bounds.midX + gap, y: bounds.midY)
        let width: CGFloat = picture.isHidden ? 44 : 94
        routes.frame = CGRect(x: safe.maxX - width, y: safe.minY, width: width, height: 44)
        let titleX = landscape ? safe.minX + width + 12 : close.frame.maxX + 12
        heading.textAlignment = landscape ? .center : .natural
        heading.frame = CGRect(x: titleX, y: safe.minY, width: max(0, routes.frame.minX - titleX - 12), height: 44)
        let count = [subtitles, audio, settings, nextEpisode].filter { !$0.isHidden }.count
        let buttons = CGFloat(count) * 48
        let inline = safe.width - buttons >= 370 && landscape
        tools.frame = CGRect(x: inline ? safe.maxX - buttons : safe.midX - buttons / 2,
                             y: safe.maxY - 44, width: buttons, height: 44)
        let trackY = tools.frame.minY - (inline || compact ? 0 : 54)
        let end = inline && !compact ? tools.frame.minX - 16 : safe.maxX
        let timeWidth: CGFloat = duration >= 3600 ? 68 : 50
        elapsed.frame = CGRect(x: safe.minX, y: trackY, width: timeWidth, height: 44)
        remaining.frame = CGRect(x: end - timeWidth, y: trackY, width: timeWidth, height: 44)
        slider.frame = CGRect(x: elapsed.frame.maxX, y: trackY, width: max(1, remaining.frame.minX - elapsed.frame.maxX), height: 44)
        let fit = notice.sizeThatFits(CGSize(width: safe.width - 28, height: 50))
        notice.bounds.size = CGSize(width: fit.width + 28, height: fit.height + 12)
        notice.center = CGPoint(x: bounds.midX, y: max(safe.minY + 68, bounds.midY - 82))
    }

    func controls(_ data: [String: Any]) {
        heading.text = data["title"] as? String
        if let length = data["length"] as? Double, length > 0, let film {
            duration = length
            progress(film.position, playing: film.wantsPlayback)
        }
        options.controls(data)
        nextEpisode.isHidden = data["next"] as? Bool != true
        let error = data["error"] as? String ?? ""
        let message = error.isEmpty ? data["pending"] as? String ?? "" : error
        if message != notice.text {
            notice.text = message
            notice.isHidden = message.isEmpty
            if !message.isEmpty { UIAccessibility.post(notification: .announcement, argument: message) }
        }
        view.setNeedsLayout()
    }

    func follow(_ film: Film) {
        self.film = film
        native.follow(film.player.currentItem)
        waitForVideo(!film.displayable)
        progress(film.position, playing: film.wantsPlayback)
    }

    func restart() {
        started = false
        duration = 0
        notice.text = nil
        notice.isHidden = true
        waitForVideo(true)
        if !visible { show(true) }
    }

    func detach() {
        waitForVideo(false)
        hiding?.cancel()
        native.follow(nil)
        film = nil
    }

    var showingWait: Bool { !spinner.isHidden }

    func waitForVideo(_ waiting: Bool) {
        if !started {
            for control in chrome.subviews where control !== close { control.isHidden = waiting }
            started = !waiting
            view.setNeedsLayout()
        }
        guard waiting != (delay != nil) else { return }
        film?.subtitle?.isHidden = waiting
        if !waiting {
            delay?.cancel()
            delay = nil
            spinner.isHidden = true
            spinner.removeAllAnimations()
            play.imageView?.isHidden = false
            scheduleHide()
            return
        }
        hiding?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            let spin = CABasicAnimation(keyPath: "transform.rotation")
            spin.toValue = 2 * Double.pi
            spin.duration = 0.85
            spin.repeatCount = .infinity
            self.spinner.isHidden = false
            self.spinner.add(spin, forKey: "spin")
            self.play.imageView?.isHidden = true
            if UIAccessibility.isVoiceOverRunning { UIAccessibility.post(notification: .announcement, argument: "Loading") }
        }
        delay = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
    }

    func progress(_ time: Double, playing: Bool) {
        if self.playing != playing {
            self.playing = playing
            play.accessibilityLabel = playing ? "Pause" : "Play"
            play.setImage(UIImage(systemName: playing ? "pause.fill" : "play.fill"), for: .normal)
            if !playing { show(true) } else { scheduleHide() }
        }
        guard !slider.isTracking else { return }
        let length = film?.player.currentItem?.duration.seconds ?? 0
        if length.isFinite, length > 0, duration != length {
            duration = length
            view.setNeedsLayout()
        }
        slider.isEnabled = duration > 0
        if slider.maximumValue != Float(duration) { slider.maximumValue = Float(duration) }
        slider.value = Float(time)
        showTime(time)
    }

    private func showTime(_ time: Double) {
        func clock(_ seconds: Double) -> String {
            let t = max(0, Int(seconds))
            return (t >= 3600 ? "\(t / 3600):" : "") + String(format: "%02d:%02d", t / 60 % 60, t % 60)
        }
        elapsed.text = clock(time)
        slider.accessibilityValue = elapsed.text
        remaining.text = duration > 0 ? "−" + clock(duration - time) : "–:––"
    }

    @objc private func scrub() {
        if !slider.isTracking { return seek() }
        hiding?.cancel()
        showTime(Double(slider.value))
    }
    @objc private func seek() {
        // A drag can send both valueChanged and touchUp for the same position.
        guard let film, Float(film.position) != slider.value else { return scheduleHide() }
        remote(["Seek": ["to": Double(slider.value)]])
    }
    private func skip(_ by: Double) { remote(["Skip": ["by": by]]) }
    private func remote(_ press: Any) {
        guard film != nil else { return }
        scheduleHide()
        Host.shared.hear(["Remote": ["press": press]])
        Host.shared.flushPlayback()
    }

    @objc private func voiceOver() { show(true) }
    @objc private func toggle() {
        if layout == .floating { Host.shared.browseVideo(false) }
        else if started { show(!visible) }
    }

    @objc private func scheduleHide() {
        hiding?.cancel()
        guard visible && playing && delay == nil && !UIAccessibility.isVoiceOverRunning else { return }
        let hide = DispatchWorkItem { [weak self] in
            guard let self, !self.slider.isTracking, self.presentedViewController == nil else { return }
            self.show(false)
        }
        hiding = hide
        DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: hide)
    }

    private func show(_ show: Bool) {
        visible = show || UIAccessibility.isVoiceOverRunning
        scheduleHide()
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2,
                       delay: 0, options: [.allowUserInteraction, .beginFromCurrentState]) {
            self.chrome.alpha = self.visible ? 1 : 0
        }
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        guard film?.system?.inPicture != true || gesture is UITapGestureRecognizer else { return false }
        if gesture === swipe && (layout != .full || !touch.startsAtLeftEdge) { return false }
        let target = touch.view
        return target === view || target === chrome || target === film
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard let pan = gesture as? UIPanGestureRecognizer else { return true }
        let speed = pan.velocity(in: view)
        if layout == .floating { return true }
        if pan === swipe { return speed.x > abs(speed.y) }
        return abs(speed.y) > abs(speed.x) && (speed.y > 0 || started && layout == .full)
    }

    private func dismissFilm() {
        guard let film, film.system?.controller === self else { return }
        Host.shared.closeVideo()
    }

    var dragging: Bool {
        pan.state == .began || pan.state == .changed || swipe.state == .began || swipe.state == .changed
    }

    func place(in safe: CGRect) {
        let width = min((safe.width * 0.48).rounded(), 240)
        let size = CGSize(width: width, height: (width * 9 / 16).rounded())
        let room = safe.insetBy(dx: 12, dy: 12)
        view.frame = CGRect(x: room.minX + (room.width - size.width) * corner.x,
                            y: room.minY + (room.height - size.height) * corner.y,
                            width: size.width, height: size.height)
    }

    private func moveVideo(_ pan: UIPanGestureRecognizer) {
        guard let parent = view.superview else { return }
        let safe = parent.safeAreaLayoutGuide.layoutFrame
        if pan.state == .changed {
            let delta = pan.translation(in: parent)
            view.center = CGPoint(x: view.center.x + delta.x, y: view.center.y + delta.y)
            pan.setTranslation(.zero, in: parent)
        } else if pan.state == .ended || pan.state == .cancelled {
            corner = CGPoint(x: view.center.x < safe.midX ? 0 : 1, y: view.center.y < safe.midY ? 0 : 1)
            UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2) { self.place(in: safe) }
        }
    }

    @objc private func drag(_ pan: UIPanGestureRecognizer) {
        if layout == .floating { return moveVideo(pan) }
        let side = pan === swipe
        let offset = pan.translation(in: view.window)
        let speed = pan.velocity(in: view.window)
        if pan.state == .began {
            startFrame = view.frame
            swipingUp = !side && speed.y < 0
        }
        let direction: CGFloat = swipingUp ? -1 : 1
        let amount = max(0, side ? offset.x : direction * offset.y)
        let velocity = side ? speed.x : direction * speed.y
        let limit = min(swipingUp ? 120 : 220, (side ? view.bounds.width : view.bounds.height) * 0.36)
        let reduced = UIAccessibility.isReduceMotionEnabled
        switch pan.state {
        case .began, .changed:
            if !reduced {
                let by = swipingUp ? min(amount, view.bounds.height * 0.3) : amount
                view.frame = startFrame.offsetBy(dx: side ? by : 0, dy: side ? 0 : direction * by)
            }
            if !swipingUp && layout == .full { view.alpha = 1 - 0.3 * min(amount / limit, 1) }
        case .ended, .failed, .cancelled:
            if pan.state == .ended && startFrame.size == view.bounds.size && amount >= 32 && velocity > -250 && amount + velocity * 0.15 >= limit {
                if !swipingUp && layout == .full { return dismissFilm() }
                if Host.shared.browseVideo(swipingUp) { return }
            }
            UIView.animate(withDuration: reduced ? 0.1 : 0.2) { Host.shared.layoutVideo(); self.view.alpha = 1 }
        default: break
        }
    }
}

private final class OptionButton: UIButton {
    var onMenu: ((Bool) -> Void)?
    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration,
                                         animator: UIContextMenuInteractionAnimating?) {
        super.contextMenuInteraction(interaction, willDisplayMenuFor: configuration, animator: animator)
        onMenu?(true)
    }
    override func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
                                         animator: UIContextMenuInteractionAnimating?) {
        super.contextMenuInteraction(interaction, willEndFor: configuration, animator: animator)
        onMenu?(false)
    }
}
