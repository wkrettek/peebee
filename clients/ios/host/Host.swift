// Does what the app asks for: requests, remembering the sign-in, posters and the film. The app decides
// everything. `Do` and `Event` in app/app.blood say what each job means.
import Accelerate
import UIKit
import VideoToolbox

@MainActor final class Host {
    static let shared = Host()
    private var handle: UInt64 = 0
    private weak var page: PlayerViewController?
    private weak var surface: UIView?
    private var backGesture: BackGesture?
    private var embedded: [NSLayoutConstraint] = []
    private var edgeToEdge: [NSLayoutConstraint] = []
    private var expanded = false
    private let swipeUp = UISwipeGestureRecognizer()
    let showDetails = UIAccessibilityCustomAction(name: "Show details") { _ in Host.shared.browseVideo(true) }
    private let film = Film()
    private let system = SystemPlayer()
    private var waking = false
    private var pendingSystem = false
    private var resumeWhenVisible = false
    private var background: Bool { UIApplication.shared.applicationState == .background && !system.inPicture }
    private var visible: Bool {
        system.inPicture || system.controller != nil || page?.view.window != nil && page?.presentedViewController == nil
    }
    private lazy var web = URLSession(configuration: .ephemeral)
    // Posters may be kept: their address changes with the picture.
    private lazy var gallery = URLSession(configuration: .default)

    func attach(to page: PlayerViewController) {
        self.page = page
        peebee_open = { Host.shared.open() }
        peebee_stepped = { Host.shared.stepped(showing: $0, secret: $1, input: $2, field: $3) }
        page.loadViewIfNeeded()
        let surface = page.view.subviews[0]
        self.surface = surface
        page.view.backgroundColor = .black
        surface.backgroundColor = .clear
        // The library follows the keyboard. The player lays out its own safe controls.
        embedded = page.view.constraints.filter { $0.firstItem === surface }
        edgeToEdge = [
            surface.topAnchor.constraint(equalTo: page.view.topAnchor),
            surface.bottomAnchor.constraint(equalTo: page.view.bottomAnchor),
            surface.leadingAnchor.constraint(equalTo: page.view.leadingAnchor),
            surface.trailingAnchor.constraint(equalTo: page.view.trailingAnchor),
        ]
        film.frame = page.view.bounds
        film.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        system.subtitle.frame = film.bounds
        film.addSubview(system.subtitle)
        film.subtitle = system.subtitle
        page.view.insertSubview(film, belowSubview: surface)
        swipeUp.direction = .up
        swipeUp.isEnabled = false
        swipeUp.addTarget(self, action: #selector(openDetails))
        surface.addGestureRecognizer(swipeUp)
        backGesture = BackGesture(page: page, surface: surface) { [weak self] commit in
            guard let self, self.handle != 0, self.system.controller?.layout != .full, !self.pendingSystem else { return false }
            return app_back(self.handle, commit)
        }
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.hear("Foreground") }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { if let self, !self.system.inPicture { self.closing() } }
        }
    }

    @objc private func openDetails() { browseVideo(true) }

    @discardableResult func browseVideo(_ open: Bool) -> Bool {
        guard app_browse_video(handle, open) else { return false }
        if !open { system.restorePicture() }
        surface?.perform(Selector(("stopGlide")))
        surface?.perform(Selector(("tick:")), with: nil)
        return true
    }

    func closeVideo() {
        hear(["Remote": ["press": "Stop"]])
        jobs()
    }

    private func stop() {
        pendingSystem = false
        resumeWhenVisible = false
        film.stop()
        system.close()
        system.subtitle.clear()
        surface?.isHidden = false
    }

    func presentPlayer() {
        guard !background else { return }
        if pendingSystem, let page {
            system.show(from: page, film: film)
            pendingSystem = system.controller == nil
            showFilm(true, system.controller?.layout ?? .full)
        }
        if resumeWhenVisible && visible {
            resumeWhenVisible = false
            film.resume()
        }
    }

    func media(_ state: String, at: Double, buffered: Double) {
        if state == "Playing" && background { return film.pause() }
        hear(["Media": ["now": state, "at": at, "end": buffered.isFinite ? buffered : 0]])
        if state == "Ended" { flushPlayback() }
    }

    // MARK: Talking to the app

    private func open() -> UInt64 {
        let start: [String: Any] = [
            "server": "", "client": "Peebee iOS", "device": UIDevice.current.name, "device_id": Keep.device(),
            "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0",
            "saved": Keep.saved(), "kept": Keep.kept(), "codecs": ["av1": VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)],
            "overlays": true, "under": true, "windowed": true, "quick": true, "readies": true, "stages": true, "typesets": true,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: start) else { return 0 }
        handle = data.withUnsafeBytes { blood_ios_open($0.bindMemory(to: UInt8.self).baseAddress, $0.count) }
        if let page { safeArea(page.view.safeAreaInsets) }
        return handle
    }

    func safeArea(_ inset: UIEdgeInsets) {
        hear(["SafeArea": ["side": max(inset.left, inset.right), "top": inset.top, "bottom": inset.bottom]])
    }

    func hear(_ event: Any) {
        guard let data = try? JSONSerialization.data(withJSONObject: event, options: .fragmentsAllowed) else { return }
        send(data) { app_hear(handle, $0, $1) }
    }

    // Tell the app immediately but draw once for a batch of events.
    private func send(_ data: Data, _ call: (UnsafePointer<UInt8>?, Int) -> Bool) {
        guard handle != 0, data.withUnsafeBytes({ call($0.bindMemory(to: UInt8.self).baseAddress, $0.count) }), !waking else { return }
        waking = true
        DispatchQueue.main.async { [self] in
            waking = false
            // A covered or inactive surface ignores ticks. Stops and progress still have to go out.
            let active = surface?.window != nil && UIApplication.shared.applicationState == .active
            if system.controller?.layout == .full || !active { jobs() }
            if active && system.controller?.layout != .full { surface?.perform(Selector(("tick:")), with: nil) }
        }
    }

    private func stepped(showing: Bool, secret: Bool, input: UITextField, field: UIAccessibilityElement?) {
        let card = app_card(handle)
        swipeUp.isEnabled = card.swipe_up
        backGesture?.onCard = card.visible
        if card.slide != 0 { backGesture?.slide(opening: card.slide > 0) }
        jobs()
        let native = app_native_video(handle)
        if showing && !native && UIAccessibility.isVoiceOverRunning {
            let buttons = surface?.accessibilityElements as? [UIAccessibilityElement]
            let play = buttons?.first { $0.accessibilityLabel == "Play" || $0.accessibilityLabel == "Pause" }
            play?.accessibilityCustomActions = card.swipe_up ? [showDetails] : nil
        }
        if showing && system.controller == nil && native { pendingSystem = true }
        if !native && system.controller != nil { system.close() }
        if pendingSystem || resumeWhenVisible { presentPlayer() }
        showFilm(showing, card.pinned ? .pinned : card.floating ? .floating : .full)
        let keyboard: UIKeyboardType = field.map { $0.accessibilityLabel == "Server" ? .URL : .default } ?? input.keyboardType
        if input.isSecureTextEntry != secret || input.keyboardType != keyboard {
            input.isSecureTextEntry = secret
            input.keyboardType = keyboard
            if input.isFirstResponder { input.reloadInputViews() }
        }
        // Let VoiceOver read the native editor in place of Blood's field.
        input.isAccessibilityElement = field != nil
        guard let field else { return }
        input.accessibilityLabel = field.accessibilityLabel
        input.accessibilityFrame = field.accessibilityFrame
        surface?.accessibilityElements = surface?.accessibilityElements?.map { $0 as AnyObject === field ? input : $0 }
    }

    // A newer menu event may already have cancelled a replacement in the app.
    func flushPlayback() {
        if waking { jobs() }
    }

    private func jobs() {
        let size = app_todo(handle)
        guard size > 0 else { return }
        var data = Data(count: Int(size))
        let got = data.withUnsafeMutableBytes { app_read(handle, $0.bindMemory(to: UInt8.self).baseAddress, $0.count) }
        guard got == size, let jobs = try? JSONSerialization.jsonObject(with: data) as? [Any] else { return }
        for job in jobs {
            // One of the app's `Do`: {"Fetch":{...}}, or only its name if it carries nothing.
            if let name = job as? String { run(name, [:]) } else if let (name, data) = (job as? [String: Any])?.first { run(name, data as? [String: Any] ?? [:]) }
        }
        // Play may have used the prepared item in the same batch.
        if film.preparing && film.isHidden { system.prepare() }
    }

    private func run(_ name: String, _ d: [String: Any]) {
        let url = d["url"] as? String ?? "", at = d["at"] as? Double ?? 0
        switch name {
        case "Fetch": fetch(d, url)
        // iOS stops the clock while the app is in the background.
        case "Wake":
            let id = (d["id"] as? NSNumber)?.intValue ?? 0
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds((d["after"] as? NSNumber)?.intValue ?? 0)) { self.hear(["Awake": ["id": id]]) }
        case "Copy":
            let id = d["id"] as? String ?? "", text = d["text"] as? String ?? ""
            UIPasteboard.general.string = text
            DispatchQueue.main.async { self.hear(["Copied": ["id": id, "ok": true]]) }
        case "Save": Keep.save(d["text"] as? String ?? "")
        case "Forget": Keep.forget()
        case "Keep": Keep.keep(d["text"] as? String ?? "")
        case "Picture": picture(url, width: d["width"] as? UInt64 ?? 0, height: d["height"] as? UInt64 ?? 0)
        case "Drop": if let id = d["id"] as? UInt32 { ui_metal_release_image(peebee_renderer(surface), id) }
        case "Ready":
            film.prepare(url, at: at, hls: d["hls"] as? Bool ?? false, tag: d["tag"] as? String ?? "",
                         size: d["size"] as? Int64 ?? 0, container: d["container"] as? String ?? "",
                         remux: Remux(url, original: d["original"] as? [String: Any]))
        case "Only": VideoRanges.clear()
        case "Unready": system.unprepare(); film.unprepare()
        case "Stage": film.stage(url, audio: Film.Audio(d))
        case "Unstage": film.unstage()
        case "Play":
            let going = !background && (d["going"] as? Bool ?? true)
            resumeWhenVisible = going && !visible
            film.play(url, at: at, going: going && !resumeWhenVisible, audio: Film.Audio(d),
                      remux: Remux(url, original: d["original"] as? [String: Any]))
        case "NativePlayer":
            pendingSystem = true
            presentPlayer()
        case "Subtitles": system.tracks = d
        case "Controls":
            system.nowPlaying.title(d["title"] as? String ?? "")
            system.settings = d
        case "UpNext": system.upNext(d)
        case "Caption":
            system.subtitle.caption(d["line"] as? String ?? "", upper: d["upper"] as? Int ?? 0, size: d["size"] as? Int ?? 100)
        case "Script":
            system.subtitle.script(d["text"] as? String ?? "", player: film.player) { [weak self] ready in
                self?.hear(["Styled": ["ready": ready]])
            }
        case "FullScreen": page?.setFullScreen(d["on"] as? Bool ?? false)
        case "Speed": film.setSpeed(d["rate"] as? Float ?? 1)
        case "Pause":
            resumeWhenVisible = false
            film.pause()
        case "Resume":
            guard !background else { return hear(["Remote": ["press": "Pause"]]) }
            resumeWhenVisible = true
            presentPlayer()
        case "Seek": film.seek(to: at)
        case "Alert": film.alert(at: at)
        case "Stop":
            // A retry or the next episode replaces the stream in the same player.
            if app_native_video(handle), let controller = system.controller {
                film.stop()
                system.upNext([:])
                controller.restart()
            } else { stop() }
        default: assertionFailure("the app asked for \(name), which this host doesn't know")
        }
    }

    private func fetch(_ d: [String: Any], _ url: String) {
        let id = d["id"] as? UInt64 ?? 0
        @Sendable func answer(_ status: Int, _ body: Data? = nil) {
            DispatchQueue.main.async { [self] in
                send(body ?? Data()) { app_reply(handle, id, UInt64(max(0, status)), $0, $1) }
            }
        }
        guard let url = URL(string: url) else { return answer(0) }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        r.httpMethod = d["method"] as? String
        r.setValue(d["auth"] as? String, forHTTPHeaderField: "Authorization")
        // A place that may have no server gets less time than usual.
        if let within = d["within"] as? NSNumber, within.doubleValue > 0 { r.timeoutInterval = within.doubleValue / 1000 }
        if let body = d["body"] as? String, !body.isEmpty {
            r.httpBody = Data(body.utf8)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        web.dataTask(with: r) { data, reply, _ in answer((reply as? HTTPURLResponse)?.statusCode ?? 0, data) }.resume()
    }

    /// The app gets a moment to say where the film was left.
    func closing() {
        var task = UIBackgroundTaskIdentifier.invalid
        let finish: @MainActor @Sendable () -> Void = {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(expirationHandler: finish)
        resumeWhenVisible = false
        film.pause()
        hear("Closing")
        hear(["Remote": ["press": pendingSystem ? "Stop" : "Pause"]])
        jobs()
        DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: finish)
    }

    // MARK: Pictures

    private func picture(_ url: String, width: UInt64, height: UInt64) {
        @Sendable func answer(_ pixels: sending CGContext?) {
            Task { @MainActor [self] in
                let id = pixels.map {
                    ui_metal_upload_image(peebee_renderer(surface), 0, $0.data?.assumingMemoryBound(to: UInt8.self),
                                          UInt64($0.bytesPerRow * $0.height), UInt32($0.width), UInt32($0.height))
                } ?? 0
                hear(["Picture": ["url": url, "id": id, "pixels": pixels.map { $0.width * $0.height } ?? 0]])
            }
        }
        guard let address = URL(string: url) else { return answer(nil) }
        gallery.dataTask(with: address) { data, reply, _ in
            guard (reply as? HTTPURLResponse)?.statusCode == 200, let data else { return answer(nil) }
            answer(Self.decode(data, width: width, height: height))
        }.resume()
    }

    nonisolated private static func decode(_ data: Data, width: UInt64, height: UInt64) -> CGContext? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = info[kCGImagePropertyPixelWidth] as? UInt64, let h = info[kCGImagePropertyPixelHeight] as? UInt64,
              h > 0, w > 0, w <= 40_000_000 / h else { return nil }
        let turned = (info[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
        let crop = app_crop(w, h, width, height, turned)
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: crop.limit]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let x = Int(crop.width), y = Int(crop.height)
        guard let pixels = CGContext(data: nil, width: x, height: y, bitsPerComponent: 8, bytesPerRow: x * 4,
                                     space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        pixels.draw(image, in: rect.offsetBy(dx: CGFloat(x) / 2 - rect.midX, dy: CGFloat(y) / 2 - rect.midY))
        // Metal expects straight RGBA and applies alpha in the shader.
        var buffer = vImage_Buffer(data: pixels.data, height: UInt(y), width: UInt(x), rowBytes: x * 4)
        return vImageUnpremultiplyData_RGBA8888(&buffer, &buffer, 0) == kvImageNoError ? pixels : nil
    }

    private func showFilm(_ showing: Bool, _ layout: PlayerControls.Layout) {
        film.isHidden = !showing
        UIApplication.shared.isIdleTimerDisabled = showing
        surface?.isHidden = system.controller != nil && layout == .full
        let full = showing && layout == .full
        if full != expanded {
            expanded = full
            page?.setPlaying(full)
            NSLayoutConstraint.deactivate(full ? embedded : edgeToEdge)
            NSLayoutConstraint.activate(full ? edgeToEdge : embedded)
        }
        guard let controller = system.controller, controller.layout != layout else { return }
        controller.layout = layout
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.25, delay: 0,
                       options: [.curveEaseOut, .allowUserInteraction, .beginFromCurrentState]) {
            self.layoutVideo()
            self.page?.view.layoutIfNeeded()
        }
    }

    func layoutVideo() {
        guard let view = page?.view else { return }
        let safe = view.safeAreaLayoutGuide.layoutFrame
        let pinned = system.controller?.layout == .pinned
        let beside = pinned && safe.width > safe.height && safe.width >= 640
        let width = beside ? (safe.width * 0.5).rounded() : safe.width
        let height = pinned && !beside ? min((width * 9 / 16).rounded(), (safe.height * 0.45).rounded()) : 0
        for constraint in embedded {
            if constraint.firstAttribute == .top { constraint.constant = height }
            if constraint.firstAttribute == .leading { constraint.constant = beside ? width : 0 }
        }
        guard let controller = system.controller, !controller.dragging else { return }
        switch controller.layout {
        case .full: controller.view.frame = view.bounds
        case .pinned: controller.view.frame = CGRect(origin: safe.origin, size: CGSize(width: width, height: beside ? safe.height : height))
        case .floating: controller.place(in: safe)
        }
    }
}
