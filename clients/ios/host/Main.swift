// The app's window. Blood draws everything in it but the film, which lies under, and the posters,
// which lie on top.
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

    override var prefersStatusBarHidden: Bool { fullScreen }
    override var prefersHomeIndicatorAutoHidden: Bool { fullScreen }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        fullScreen && traitCollection.userInterfaceIdiom == .phone ? .landscape : super.supportedInterfaceOrientations
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        guard presentedViewController?.isBeingDismissed == true else { return }
        if let transition = transitionCoordinator, transition.isInteractive {
            transition.notifyWhenInteractionChanges { context in
                if !context.isCancelled { Host.shared.returned() }
            }
        } else { Host.shared.returned() }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if presentedViewController == nil { Host.shared.returned() }
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        Host.shared.safeArea(view.safeAreaInsets)
    }

    func setFullScreen(_ on: Bool) {
        guard fullScreen != on, let scene = view.window?.windowScene else { return }
        if on { restorePortrait = scene.effectiveGeometry.interfaceOrientation.isPortrait }
        fullScreen = on
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        guard traitCollection.userInterfaceIdiom == .phone else { return }
        setNeedsUpdateOfSupportedInterfaceOrientations()
        if on || restorePortrait {
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: on ? .landscape : .portrait))
        }
    }
}

/// AVKit owns the transport and PiP. Peebee keeps the stream, position and track choices.
final class SystemPlayer: NSObject, AVPlayerViewControllerDelegate {
    private(set) var controller: AVPlayerViewController?
    private(set) var inPicture = false
    private let subtitle = UILabel()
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
        if let overlay = vc.contentOverlayView {
            subtitle.translatesAutoresizingMaskIntoConstraints = false
            subtitle.numberOfLines = 0
            subtitle.textAlignment = .center
            subtitle.font = .systemFont(ofSize: 20, weight: .semibold)
            subtitle.textColor = .white
            subtitle.backgroundColor = UIColor.black.withAlphaComponent(0.68)
            subtitle.layer.cornerRadius = 4
            subtitle.clipsToBounds = true
            overlay.addSubview(subtitle)
            let guide = overlay.safeAreaLayoutGuide
            NSLayoutConstraint.activate([
                subtitle.centerXAnchor.constraint(equalTo: guide.centerXAnchor),
                subtitle.widthAnchor.constraint(lessThanOrEqualTo: guide.widthAnchor, constant: -32),
                subtitle.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -54)
            ])
        }
        presenter = page
        controller = vc
        film.system = self
        page.present(vc, animated: false)
    }

    func caption(_ line: String) { subtitle.text = line }

    func close() {
        guard let vc = controller else { return }
        controller = nil
        inPicture = false
        vc.delegate = nil
        subtitle.removeFromSuperview()
        vc.player = nil
        if vc.presentingViewController != nil && !vc.isBeingDismissed { vc.dismiss(animated: false) }
    }

    func playerViewControllerShouldAutomaticallyDismissAtPictureInPictureStart(_ player: AVPlayerViewController) -> Bool { false }
    func playerViewControllerWillStartPictureInPicture(_ player: AVPlayerViewController) { inPicture = true }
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
        if player.presentingViewController == nil { Host.shared.returned() }
        else if UIApplication.shared.applicationState == .background { Host.shared.closing() }
    }
}
