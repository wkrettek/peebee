// Does what the app asks for: requests, remembering the sign-in, posters and the film. The app decides
// everything. `Do` and `Event` in app/app.blood say what each job means.
import UIKit

final class Host {
    static let shared = Host()
    private var handle: UInt64 = 0
    private weak var page: PlayerViewController?
    private weak var surface: UIView?
    private var embedded: [NSLayoutConstraint] = []
    private var edgeToEdge: [NSLayoutConstraint] = []
    private let film = Film()
    private let system = SystemPlayer()
    private let backdrop = UIImageView()
    private let fade = CAGradientLayer()
    private let posters = UIView()
    private var pictures: [UInt32: (image: UIImage, behind: Bool, avatar: Bool)] = [:]
    private var places = [peebee_ios_Place](repeating: peebee_ios_Place(), count: 16)
    private var hung: [UIImageView] = []
    private var lastPicture: UInt32 = 0
    private var waking = false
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
            if let media = (event as? [String: Any])?["Media"] as? [String: Any],
               media["now"] as? String == "Ended" {
                self?.system.close()
            }
            self?.hear(event)
        }
        page.loadViewIfNeeded()
        let surface = page.view.subviews[0]
        self.surface = surface
        surface.subviews.compactMap { $0 as? UITextField }.first?.addTarget(self, action: #selector(typing), for: .editingDidBegin)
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
        // Only the wide picture on a film's page lies under the words and Back.
        backdrop.contentMode = .scaleAspectFill
        backdrop.clipsToBounds = true
        fade.colors = [UIColor.black.withAlphaComponent(0.36).cgColor, UIColor.clear.cgColor]
        backdrop.layer.mask = fade
        page.view.insertSubview(backdrop, belowSubview: film)
        posters.isUserInteractionEnabled = false
        posters.isAccessibilityElement = false
        page.view.addSubview(posters)
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            if let self, !self.system.inPicture { self.closing() }
        }
    }

    func returned() {
        guard system.controller != nil, !system.inPicture else { return }
        system.close()
        hear(["Remote": ["press": "Stop"]])
    }

    // MARK: Talking to the app

    private func opened(_ handle: UInt64) {
        self.handle = handle
        let start: [String: Any] = [
            "server": "", "client": "Peebee iOS", "device": UIDevice.current.name, "device_id": Keep.device(),
            "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0",
            "saved": Keep.saved(), "kept": Keep.kept(), "can": text(Film.abilities()), "overlays": true, "under": true,
            "windowed": true, "quick": true, "readies": true, "stages": true,
        ]
        give(app_start, start)
        if let page { safeArea(page.view.safeAreaInsets) }
    }

    func safeArea(_ inset: UIEdgeInsets) {
        hear(["SafeArea": ["side": max(inset.left, inset.right), "top": inset.top, "bottom": inset.bottom]])
    }

    private func text(_ value: Any) -> String {
        (try? JSONSerialization.data(withJSONObject: value, options: .fragmentsAllowed)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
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
            // The Blood surface is suspended while AVKit covers it, including in PiP.
            if system.controller != nil || surface?.window == nil || UIApplication.shared.applicationState != .active { jobs() }
            else { surface?.perform(Selector(("tick:")), with: nil) }
        }
    }

    /// After each event: do what the app wants, and put the pictures where it left room.
    private func stepped() {
        jobs()
        place()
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
        case "Picture": picture(url, whole: d["whole"] as? Bool ?? false)
        case "Drop": if let id = d["id"] as? NSNumber { pictures[id.uint32Value] = nil }
        case "Ready":
            film.prepare(url, at: at, hls: d["hls"] as? Bool ?? false, tag: d["tag"] as? String ?? "",
                         size: d["size"] as? Int64 ?? 0, container: d["container"] as? String ?? "")
            if film.isHidden { system.prepare(film.player) }
        case "Only": VideoRanges.clear()
        case "Unready": system.unprepare(); film.unprepare()
        case "Stage": film.stage(url)
        case "Unstage": film.unstage()
        case "Play":
            let background = UIApplication.shared.applicationState == .background && !system.inPicture
            film.play(url, at: at, going: !background && (d["going"] as? Bool ?? true))
        case "NativePlayer":
            if let page, UIApplication.shared.applicationState != .background { system.show(from: page, film: film) }
        case "Subtitles":
            system.subtitles(d["names"] as? [String] ?? [], selected: d["selected"] as? Int ?? -1,
                             picture: d["picture"] as? Bool ?? false)
        case "Caption": system.caption(d["line"] as? String ?? "")
        case "FullScreen": page?.setFullScreen(d["on"] as? Bool ?? false)
        case "Speed": film.setSpeed(d["rate"] as? Float ?? 1)
        case "Pause": film.pause()
        case "Resume": film.resume()
        case "Seek": film.seek(to: at)
        case "Alert": film.alert(at: at)
        case "Stop":
            system.close()
            system.caption("")
            film.stop()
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
        task = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(task) }
        hear("Closing")
        // The surface takes no events in the background, so what it wants is done here.
        stepped()
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { UIApplication.shared.endBackgroundTask(task) }
    }

    // MARK: Pictures

    // On Home the poster is a view above Blood, so its play sign and progress line
    // have to sit above it too. These four slots match SIGN_PLAY to SIGN_RESUME in home.blood.
    private static let signs: [UInt32: UIImage] = {
        func color(_ rgb: Int, _ alpha: CGFloat = 1) -> UIColor {
            UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
                    blue: CGFloat(rgb & 255) / 255, alpha: alpha)
        }
        func play(_ face: UIColor, _ ink: UIColor) -> UIImage {
            UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { draw in
                face.setFill()
                draw.cgContext.fillEllipse(in: CGRect(x: 0, y: 0, width: 40, height: 40))
                let arrow = UIBezierPath()
                arrow.move(to: CGPoint(x: 16, y: 12))
                arrow.addLine(to: CGPoint(x: 29, y: 20))
                arrow.addLine(to: CGPoint(x: 16, y: 28))
                ink.setFill()
                arrow.fill()
            }
        }
        func line(_ ink: UIColor) -> UIImage {
            UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).image { draw in
                ink.setFill()
                draw.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
            }
        }
        let watched = UIGraphicsImageRenderer(size: CGSize(width: 24, height: 24)).image { _ in
            color(0x2f7a78).setFill()
            UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: 24, height: 24)).fill()
            let check = UIBezierPath()
            check.move(to: CGPoint(x: 6.5, y: 12.5))
            check.addLine(to: CGPoint(x: 10, y: 16))
            check.addLine(to: CGPoint(x: 17.5, y: 8.5))
            check.lineWidth = 2.4
            check.lineCapStyle = .round
            color(0xfbebcb).setStroke()
            check.stroke()
        }
        return [2_000_000_002: play(color(0xdd2144), .white), 2_000_000_003: line(color(0x0f1d1d, 0.82)),
                2_000_000_004: line(color(0xe0506b)), 2_000_000_005: play(color(0xecb263), color(0x2b1a16)), 2_000_000_006: watched]
    }()

    private func picture(_ url: String, whole: Bool) {
        func answer(_ image: UIImage?) {
            DispatchQueue.main.async { [self] in
                if let image {
                    lastPicture += 1
                    // The same picture marked &wide is a card on Home.
                    pictures[lastPicture] = (image, url.contains("/Images/Backdrop/") && !url.contains("&wide"), url.contains("/UserImage?") || url.contains("&cast&"))
                }
                hear(["Picture": ["url": url, "id": image == nil ? 0 : lastPicture]])
            }
        }
        guard let address = URL(string: url) else { return answer(nil) }
        gallery.dataTask(with: address) { data, reply, _ in
            let ok = (reply as? HTTPURLResponse)?.statusCode == 200
            // Decoded and made small here, so that scrolling never waits for it.
            let image = ok ? data.flatMap(UIImage.init) : nil
            let banner = url.contains("/Images/Backdrop/") && url.contains("fillWidth=1920&")
            let size = banner ? CGSize(width: 1920, height: 1080) : CGSize(width: 480, height: 720)
            answer(whole ? image?.preparingForDisplay() : image?.preparingThumbnail(of: size))
        }.resume()
    }

    private func place() {
        guard let surface else { return }
        var count = Int(app_places(handle, &places, places.count))
        if count > places.count {
            places = Array(repeating: peebee_ios_Place(), count: count)
            count = Int(app_places(handle, &places, places.count))
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        posters.frame = surface.frame
        var used = 0, showing = false
        var behind: UIImage?
        for p in places.prefix(count) {
            let id = p.id, rect = CGRect(x: CGFloat(p.x), y: CGFloat(p.y), width: CGFloat(p.w), height: CGFloat(p.h))
            if id == Film.slot { showing = true; continue }
            if let picture = pictures[id], picture.behind {
                behind = picture.image
                backdrop.frame = rect.offsetBy(dx: surface.frame.minX, dy: surface.frame.minY)
                fade.frame = backdrop.bounds
                continue
            }
            guard let image = pictures[id]?.image ?? Self.signs[id] else { continue }
            if used == hung.count {
                let v = UIImageView()
                v.contentMode = .scaleAspectFill
                v.clipsToBounds = true
                posters.addSubview(v)
                hung.append(v)
            }
            let v = hung[used]
            used += 1
            v.isHidden = false
            if v.image !== image { v.image = image }
            v.layer.cornerRadius = pictures[id]?.avatar == true ? rect.width / 2 : (Self.signs[id] == nil ? 8 : 2.5)
            v.frame = rect
            // An empty clip means none.
            let clip = CGRect(x: CGFloat(p.clip_x), y: CGFloat(p.clip_y), width: CGFloat(p.clip_w), height: CGFloat(p.clip_h))
            if clip.isEmpty || clip.contains(rect) { v.layer.mask = nil } else {
                let mask = v.layer.mask ?? CALayer()
                mask.backgroundColor = UIColor.black.cgColor
                mask.frame = clip.intersection(rect).offsetBy(dx: -rect.minX, dy: -rect.minY)
                v.layer.mask = mask
            }
        }
        for v in hung[used...] { v.isHidden = true; v.image = nil }
        if backdrop.image !== behind { backdrop.image = behind }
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
