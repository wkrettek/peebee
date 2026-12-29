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

/// AVKit owns the transport and PiP. Peebee keeps the stream, position and track choices.
final class SystemPlayer: NSObject, AVPlayerViewControllerDelegate {
    private(set) var controller: AVPlayerViewController?
    private(set) var inPicture = false
    private let subtitle = SubtitleOverlay()
    var selectSubtitle: (Int?) -> Void = { _ in }
    private var prepared: AVPlayerViewController?
    private weak var presenter: UIViewController?

    func prepare(_ player: AVPlayer) {
        guard controller == nil && prepared == nil else { return }
        let vc = AVPlayerViewController()
        vc.updatesNowPlayingInfoCenter = false
        vc.allowsPictureInPicturePlayback = false
        vc.player = player
        prepared = vc
    }

    func unprepare() { prepared = nil }

    func show(from page: UIViewController, film: Film) {
        guard controller == nil, page.presentedViewController == nil, page.view.window != nil else { return }
        let vc = prepared ?? AVPlayerViewController()
        prepared = nil
        vc.updatesNowPlayingInfoCenter = true
        vc.modalPresentationStyle = .fullScreen
        vc.delegate = self
        vc.allowsPictureInPicturePlayback = true
        vc.canStartPictureInPictureAutomaticallyFromInline = true
        vc.view.accessibilityIdentifier = "PeebeeSystemPlayer"
        presenter = page
        controller = vc
        film.system = self
        subtitle.attach(to: vc, select: selectSubtitle)
        page.present(vc, animated: false)
    }

    func caption(_ line: String) { subtitle.caption(line) }
    func subtitles(_ names: [String], selected: Int, picture: Bool = false) {
        subtitle.tracks(names, selected: selected, picture: picture)
    }

    func close() {
        guard let vc = controller else { return }
        controller = nil
        inPicture = false
        vc.delegate = nil
        subtitle.detach()
        vc.player = nil
        if vc.presentingViewController != nil && !vc.isBeingDismissed { vc.dismiss(animated: false) }
    }

    func playerViewControllerShouldAutomaticallyDismissAtPictureInPictureStart(_ player: AVPlayerViewController) -> Bool { false }
    func playerViewControllerWillStartPictureInPicture(_ player: AVPlayerViewController) {
        if player === controller { inPicture = true }
    }
    func playerViewController(_ player: AVPlayerViewController, failedToStartPictureInPictureWithError error: Error) {
        playerViewControllerDidStopPictureInPicture(player)
    }
    func playerViewController(_ player: AVPlayerViewController, restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completion: @escaping (Bool) -> Void) {
        guard player === controller else { return completion(false) }
        if player.presentingViewController != nil { return completion(true) }
        guard let presenter, presenter.view.window != nil, presenter.presentedViewController == nil else { return completion(false) }
        presenter.present(player, animated: true) { completion(player.presentingViewController != nil) }
    }
    func playerViewControllerDidStopPictureInPicture(_ player: AVPlayerViewController) {
        guard player === controller else { return }
        inPicture = false
        if player.presentingViewController == nil { Host.shared.returned(from: player) }
        else if UIApplication.shared.applicationState == .background { Host.shared.closing() }
    }
}
