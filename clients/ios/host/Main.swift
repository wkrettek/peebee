// The app's window. Blood draws everything in it but the film, which lies under, and the posters,
// which lie on top.
import UIKit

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
