// Does what the app asks for: requests, remembering the sign-in, posters and the film. The app decides
// everything. `Do` and `Event` in app/app.blood say what each job means.
import Accelerate
import UIKit
import VideoToolbox

final class Host {
    static let shared = Host()
    private var handle: UInt64 = 0
    private weak var page: PlayerViewController?
    private weak var surface: UIView?
    private var embedded: [NSLayoutConstraint] = []
    private var edgeToEdge: [NSLayoutConstraint] = []
    private let film = Film()
    private let system = SystemPlayer()
    private var waking = false
    private var pendingSystem = false
    private var resumeWhenVisible = false
    private var background: Bool { UIApplication.shared.applicationState == .background && !system.inPicture }
    private var visible: Bool {
        system.inPicture || system.controller != nil || page?.view.window != nil && page?.presentedViewController == nil
    }
    private lazy var web: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 20
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()
    // Posters may be kept: their address changes with the picture.
    private lazy var gallery = URLSession(configuration: .default)

    func attach(to page: PlayerViewController) {
        self.page = page
        peebee_opened = { Host.shared.opened($0) }
        peebee_stepped = { kind in
            Host.shared.stepped()
            // A touch brings the player's controls back.
            if kind == UInt32(PEEBEE_TOUCHED), !Host.shared.film.isHidden { Host.shared.hear("Touched") }
        }
        system.selectSubtitle = { [weak self] index in
            if let index { self?.hear(["SelectSubtitle": ["index": index]]) }
            else { self?.hear("NativeSubtitle") }
        }
        film.hear = { [weak self] event in
            guard let self else { return }
            if let media = (event as? [String: Any])?["Media"] as? [String: Any] {
                switch media["now"] as? String {
                case "Ended": stop()
                case "Playing" where background: return film.pause()
                default: break
                }
            }
            hear(event)
        }
        page.loadViewIfNeeded()
        let surface = page.view.subviews[0]
        self.surface = surface
        surface.subviews.compactMap { $0 as? UITextField }.first?.addTarget(self, action: #selector(typing), for: .editingDidBegin)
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
        page.view.insertSubview(film, belowSubview: surface)
        NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            self?.hear("Foreground")
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            if let self, !self.system.inPicture { self.closing() }
        }
    }

    func returned(from dismissed: UIViewController? = nil) {
        guard let current = system.controller else { return presentPlayer() }
        guard !system.inPicture, dismissed == nil || dismissed === current else { return }
        hear(["Remote": ["press": "Stop"]])
        jobs()
    }

    private func stop() {
        pendingSystem = false
        resumeWhenVisible = false
        film.stop()
        system.close()
        system.caption("")
    }

    // The previous controller can still cover the page when the next part is ready.
    private func presentPlayer() {
        guard !background else { return }
        if pendingSystem, let page {
            system.show(from: page, film: film)
            pendingSystem = system.controller == nil
        }
        if resumeWhenVisible && visible {
            resumeWhenVisible = false
            film.resume()
        }
    }

    // MARK: Talking to the app

    private func opened(_ handle: UInt64) {
        self.handle = handle
        let start: [String: Any] = [
            "server": "", "client": "Peebee iOS", "device": UIDevice.current.name, "device_id": Keep.device(),
            "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0",
            "saved": Keep.saved(), "kept": Keep.kept(), "codecs": ["av1": VTIsHardwareDecodeSupported(kCMVideoCodecType_AV1)],
            "overlays": true, "under": true, "windowed": true, "quick": true, "readies": true, "stages": true,
        ]
        give(app_start, start)
        if let page { safeArea(page.view.safeAreaInsets) }
    }

    func safeArea(_ inset: UIEdgeInsets) {
        hear(["SafeArea": ["side": max(inset.left, inset.right), "top": inset.top, "bottom": inset.bottom]])
    }

    private func give(_ call: (UInt64, UnsafePointer<UInt8>?, Int) -> Bool, _ value: Any) {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed) else { return }
        let bytes = [UInt8](data)
        _ = bytes.withUnsafeBufferPointer { call(handle, $0.baseAddress, $0.count) }
    }

    private func take(_ call: (UInt64) -> UInt32) -> [Any] {
        let size = call(handle)
        guard size > 0 else { return [] }
        var bytes = [UInt8](repeating: 0, count: Int(size))
        let got = bytes.withUnsafeMutableBufferPointer { app_read(handle, $0.baseAddress, $0.count) }
        return got == size ? (try? JSONSerialization.jsonObject(with: Data(bytes))) as? [Any] ?? [] : []
    }

    /// Tells the app something, and has it draw once soon after, however many things come together.
    private func hear(_ event: Any) {
        guard handle != 0 else { return }
        give(app_hear, event)
        guard !waking else { return }
        waking = true
        DispatchQueue.main.async { [self] in
            waking = false
            // A covered or inactive surface ignores ticks. Stops and progress still have to go out.
            if system.controller != nil || surface?.window == nil || UIApplication.shared.applicationState != .active { jobs() }
            else { surface?.perform(Selector(("tick:")), with: nil) }
        }
    }

    private func stepped() {
        jobs()
        if pendingSystem || resumeWhenVisible { presentPlayer() }
        showFilm(app_showing(handle))
        typing()
    }

    private func jobs() {
        for job in take(app_todo) {
            // One of the app's `Do`: {"Fetch":{...}}, or only its name if it carries nothing.
            if let name = job as? String { run(name, [:]) } else if let (name, data) = (job as? [String: Any])?.first { run(name, data as? [String: Any] ?? [:]) }
        }
    }

    /// Blood draws the boxes, and the text goes through one hidden `UITextField`. iOS has to know which
    /// box that stands for: VoiceOver reads out what is typed, and the keyboard mustn't learn a password.
    @objc private func typing() {
        guard let surface, let box = surface.subviews.compactMap({ $0 as? UITextField }).first else { return }
        if box.autocapitalizationType != .none { box.autocapitalizationType = .none }
        let seen = take(app_typing).first as? [String: Any], secret = seen?["secret"] as? Bool ?? false
        let name = seen?["name"] as? String
        let keyboard: UIKeyboardType = name == "Server" ? .URL : .default
        if box.isSecureTextEntry != secret || box.keyboardType != keyboard {
            box.isSecureTextEntry = secret
            box.keyboardType = keyboard
            if box.isFirstResponder { box.reloadInputViews() }
        }
        guard let seen, box.isFirstResponder else { return box.isAccessibilityElement = false }
        func n(_ key: String) -> CGFloat { CGFloat((seen[key] as? NSNumber)?.doubleValue ?? 0) }
        let place = CGRect(x: n("x"), y: n("y"), width: n("w"), height: n("h"))
        box.isAccessibilityElement = true
        box.accessibilityLabel = name
        box.accessibilityFrame = UIAccessibility.convertToScreenCoordinates(place, in: surface)
        // It takes the place of the drawn box, or everything would be read twice.
        surface.accessibilityElements = (surface.accessibilityElements ?? []).map {
            ($0 as? UIAccessibilityElement)?.accessibilityLabel == name && (($0 as? UIAccessibilityElement)?.accessibilityFrameInContainerSpace.contains(CGPoint(x: place.midX, y: place.midY)) ?? false) ? box : $0
        }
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
        case "Picture": picture(url, width: d["width"] as? Int ?? 0, height: d["height"] as? Int ?? 0)
        case "Drop": if let id = d["id"] as? UInt32 { ui_metal_release_image(peebee_renderer(surface), id) }
        case "Ready":
            film.prepare(url, at: at, hls: d["hls"] as? Bool ?? false, tag: d["tag"] as? String ?? "",
                         size: d["size"] as? Int64 ?? 0, container: d["container"] as? String ?? "")
            // When Play follows Ready in this frame, start the video load before setting up AVKit.
            if film.isHidden && !app_showing(handle) { system.prepare(film.player) }
        case "Only": VideoRanges.clear()
        case "Unready": system.unprepare(); film.unprepare()
        case "Stage": film.stage(url)
        case "Unstage": film.unstage()
        case "Play":
            let going = !background && (d["going"] as? Bool ?? true)
            resumeWhenVisible = going && !visible
            film.play(url, at: at, going: going && !resumeWhenVisible)
        case "NativePlayer":
            pendingSystem = true
            presentPlayer()
        case "Subtitles":
            system.subtitles(d["names"] as? [String] ?? [], selected: d["selected"] as? Int ?? -1,
                             picture: d["picture"] as? Bool ?? false)
        case "Caption": system.caption(d["line"] as? String ?? "")
        case "FullScreen": page?.setFullScreen(d["on"] as? Bool ?? false)
        case "Speed": film.setSpeed(d["rate"] as? Float ?? 1)
        case "Pause":
            resumeWhenVisible = false
            film.pause()
        case "Resume":
            resumeWhenVisible = !background
            presentPlayer()
        case "Seek": film.seek(to: at)
        case "Alert": film.alert(at: at)
        case "Stop": stop()
        default: assertionFailure("the app asked for \(name), which this host doesn't know")
        }
    }

    private func fetch(_ d: [String: Any], _ url: String) {
        let id = d["id"] ?? 0
        func answer(_ status: Int, _ body: String) {
            DispatchQueue.main.async { self.hear(["Reply": ["id": id, "status": status, "body": body]]) }
        }
        guard let url = URL(string: url) else { return answer(0, "") }
        var r = URLRequest(url: url)
        r.httpMethod = d["method"] as? String
        r.setValue(d["auth"] as? String, forHTTPHeaderField: "Authorization")
        // A place that may have no server gets less time than usual.
        if let within = d["within"] as? NSNumber, within.doubleValue > 0 { r.timeoutInterval = within.doubleValue / 1000 }
        if let body = d["body"] as? String, !body.isEmpty {
            r.httpBody = Data(body.utf8)
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        web.dataTask(with: r) { data, reply, _ in
            answer((reply as? HTTPURLResponse)?.statusCode ?? 0, String(decoding: data ?? Data(), as: UTF8.self))
        }.resume()
    }

    /// The app gets a moment to say where the film was left.
    func closing() {
        var task = UIBackgroundTaskIdentifier.invalid
        func finish() {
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

    private func picture(_ url: String, width: Int, height: Int) {
        func answer(_ pixels: CGContext?) {
            DispatchQueue.main.async { [self] in
                let id = pixels.map {
                    ui_metal_upload_image(peebee_renderer(surface), 0, $0.data?.assumingMemoryBound(to: UInt8.self),
                                          UInt64($0.bytesPerRow * $0.height), UInt32($0.width), UInt32($0.height))
                } ?? 0
                hear(["Picture": ["url": url, "id": id]])
            }
        }
        guard let address = URL(string: url) else { return answer(nil) }
        gallery.dataTask(with: address) { data, reply, _ in
            guard (reply as? HTTPURLResponse)?.statusCode == 200, let data else { return answer(nil) }
            answer(Self.decode(data, width: width, height: height))
        }.resume()
    }

    private static func decode(_ data: Data, width: Int, height: Int) -> CGContext? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = info[kCGImagePropertyPixelWidth] as? Int, let h = info[kCGImagePropertyPixelHeight] as? Int,
              h > 0, w > 0, w <= 40_000_000 / h else { return nil }
        // Apply EXIF orientation before cropping. Preview sheets keep every pixel.
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: max(w, h)]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let size = CGSize(width: image.width, height: image.height)
        let scale = width == 0 ? 1 : max(CGFloat(width) / size.width, CGFloat(height) / size.height)
        let x = width == 0 ? image.width : max(1, Int(CGFloat(width) / max(1, scale)))
        let y = height == 0 ? image.height : max(1, Int(CGFloat(height) / max(1, scale)))
        guard let pixels = CGContext(data: nil, width: x, height: y, bitsPerComponent: 8, bytesPerRow: x * 4,
                                     space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        let rect = CGRect(x: 0, y: 0, width: size.width * min(1, scale), height: size.height * min(1, scale))
        pixels.draw(image, in: rect.offsetBy(dx: CGFloat(x) / 2 - rect.midX, dy: CGFloat(y) / 2 - rect.midY))
        // Metal expects straight RGBA and applies alpha in the shader.
        var buffer = vImage_Buffer(data: pixels.data, height: UInt(y), width: UInt(x), rowBytes: x * 4)
        return vImageUnpremultiplyData_RGBA8888(&buffer, &buffer, 0) == kvImageNoError ? pixels : nil
    }

    private func showFilm(_ showing: Bool) {
        if film.isHidden == showing {
            page?.setPlaying(showing)
            film.isHidden = !showing
            NSLayoutConstraint.deactivate(showing ? embedded : edgeToEdge)
            NSLayoutConstraint.activate(showing ? edgeToEdge : embedded)
        }
        // The screen stays on while a film is up.
        UIApplication.shared.isIdleTimerDisabled = showing
    }
}
