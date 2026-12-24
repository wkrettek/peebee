// The app's window. Blood draws everything in it but the film, which lies under, and the posters,
// which lie on top.
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_: UIApplication, didFinishLaunchingWithOptions _: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.overrideUserInterfaceStyle = .dark
        // The controller wants a file for its own state. We keep none there, so it needn't exist.
        let page = BloodViewController(snapshotURL: FileManager.default.temporaryDirectory.appendingPathComponent("none"))!
        window.rootViewController = page
        Host.shared.attach(to: page)
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    func applicationWillTerminate(_: UIApplication) { Host.shared.closing() }
}
