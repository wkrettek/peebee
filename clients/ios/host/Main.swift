// Blood draws the page over the film.
import UIKit
import AVKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func applicationWillTerminate(_: UIApplication) { Host.shared.closing() }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo _: UISceneSession, options _: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = .dark
        window.backgroundColor = .black
        // The controller wants a file for its own state. We keep none there, so it needn't exist.
        let page = PlayerViewController(snapshotURL: FileManager.default.temporaryDirectory.appendingPathComponent("none"))!
        window.rootViewController = page
        Host.shared.attach(to: page)
        window.makeKeyAndVisible()
        self.window = window
    }
}

final class PlayerViewController: BloodViewController {
    private var fullScreen = false
    private var restorePortrait = false
    private var playing = false

    override var prefersStatusBarHidden: Bool { fullScreen || playing }
    override var prefersHomeIndicatorAutoHidden: Bool { fullScreen }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        fullScreen && traitCollection.userInterfaceIdiom == .phone ? .landscape : super.supportedInterfaceOrientations
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        guard let player = presentedViewController, player.isBeingDismissed else { return }
        if let transition = transitionCoordinator, transition.isInteractive {
            transition.notifyWhenInteractionChanges { context in
                if !context.isCancelled { Host.shared.returned(from: player) }
            }
        } else { Host.shared.returned(from: player) }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if presentedViewController == nil { Host.shared.returned() }
        if !fullScreen && restorePortrait { updateOrientation() }
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        Host.shared.safeArea(view.safeAreaInsets)
    }

    func setPlaying(_ on: Bool) {
        playing = on
        setNeedsStatusBarAppearanceUpdate()
    }

    func setFullScreen(_ on: Bool) {
        guard fullScreen != on else { return }
        if on {
            restorePortrait = view.window?.windowScene?.effectiveGeometry.interfaceOrientation.isPortrait == true
        }
        fullScreen = on
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        // UIKit ignores rotation requests while the system player is dismissing.
        if presentedViewController == nil { updateOrientation() }
    }

    private func updateOrientation() {
        guard traitCollection.userInterfaceIdiom == .phone, let scene = view.window?.windowScene else { return }
        setNeedsUpdateOfSupportedInterfaceOrientations()
        if fullScreen || restorePortrait {
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: fullScreen ? .landscape : .portrait))
            if !fullScreen { restorePortrait = false }
        }
    }
}

/// Both layouts use the same layer. Only the active player owns PiP and Now Playing.
@MainActor final class SystemPlayer: NSObject, @preconcurrency AVPictureInPictureControllerDelegate {
    let subtitle = SubtitleOverlay()
    let nowPlaying = NowPlaying()
    private(set) var controller: PlayerControls?
    private(set) var inPicture = false
    private var pip: AVPictureInPictureController?
    private var possible: NSKeyValueObservation?
    private var prepared: PlayerControls?
    private weak var presenter: UIViewController?
    private weak var film: Film?
    var nextCard: (UIView & UIContentView)?
    var tracks: [String: Any]? { didSet { if let tracks { controller?.options.tracks(tracks) } } }
    var settings: [String: Any]? { didSet { if let settings { controller?.controls(settings) } } }

    func prepare() {
        if controller == nil && prepared == nil {
            prepared = PlayerControls(subtitle)
            prepared?.loadViewIfNeeded()
        }
    }

    func unprepare() { prepared = nil }

    func show(from page: UIViewController, film: Film) {
        guard controller == nil, page.presentedViewController == nil, page.view.window != nil else { return }
        let vc = prepared ?? PlayerControls(subtitle)
        prepared = nil
        self.film = film
        presenter = page
        controller = vc
        film.system = self
        subtitle.nativeControls = true
        vc.view.insertSubview(film, at: 0)
        film.frame = vc.view.bounds
        vc.follow(film)
        if let tracks { vc.options.tracks(tracks) }
        if let settings { vc.controls(settings) }
        page.present(vc, animated: false) { [weak self, weak vc, weak film] in
            guard let self, let vc, let film, self.controller === vc else { return }
            self.connect(film, vc)
        }
    }

    func follow(_ film: Film) {
        guard let controller else { return }
        controller.follow(film)
        connect(film, controller)
    }

    private func connect(_ film: Film, _ controller: PlayerControls) {
        nowPlaying.follow(film.player)
        guard AVPictureInPictureController.isPictureInPictureSupported() else { return }
        if let pip {
            if pip.contentSource?.playerLayer !== film.picture {
                pip.contentSource = .init(playerLayer: film.picture)
            }
            return
        }
        let pip = AVPictureInPictureController(contentSource: .init(playerLayer: film.picture))
        pip.delegate = self
        pip.canStartPictureInPictureAutomaticallyFromInline = true
        self.pip = pip
        controller.onPicture = { [weak pip] in
            guard let pip else { return }
            if pip.isPictureInPictureActive { pip.stopPictureInPicture() }
            else if pip.isPictureInPicturePossible { pip.startPictureInPicture() }
        }
        possible = pip.observe(\.isPictureInPicturePossible, options: [.initial, .new]) { [weak controller] pip, _ in
            DispatchQueue.main.async { controller?.picture.isEnabled = pip.isPictureInPicturePossible }
        }
    }

    func close() {
        settings = nil
        tracks = nil
        nowPlaying.clear()
        guard let vc = controller else { return }
        controller = nil
        inPicture = false
        possible = nil
        pip?.delegate = nil
        pip?.stopPictureInPicture()
        pip = nil
        vc.detach()
        nextCard?.removeFromSuperview()
        nextCard = nil
        subtitle.nativeControls = false
        subtitle.nextCard = nil
        if let film, let page = presenter {
            film.system = nil
            page.view.insertSubview(film, at: 0)
            film.frame = page.view.bounds
        }
        film = nil
        if vc.presentingViewController != nil && !vc.isBeingDismissed { vc.dismiss(animated: false) }
    }

    func pictureInPictureControllerWillStartPictureInPicture(_ pip: AVPictureInPictureController) {
        if pip === self.pip { inPicture = true }
    }
    func pictureInPictureController(_ pip: AVPictureInPictureController, failedToStartPictureInPictureWithError error: Error) {
        pictureInPictureControllerDidStopPictureInPicture(pip)
    }
    func pictureInPictureController(_ pip: AVPictureInPictureController, restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completion: @escaping (Bool) -> Void) {
        completion(pip === self.pip && controller?.presentingViewController != nil)
    }
    func pictureInPictureControllerDidStopPictureInPicture(_ pip: AVPictureInPictureController) {
        guard pip === self.pip else { return }
        inPicture = false
        if UIApplication.shared.applicationState == .background { Host.shared.closing() }
    }
}
