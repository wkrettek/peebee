// Uses the app as a person would, against a real server that e2e/ios.mjs starts. It finds things the
// way VoiceOver does, so it also checks that they can be found.
import UIKit
import XCTest

final class PeebeeTests: XCTestCase {
    private let app = XCUIApplication()

    private func thing(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).firstMatch
    }
    private func see(_ name: String, _ seconds: Double = 15, file: StaticString = #filePath, line: UInt = #line) {
        if !thing(name).waitForExistence(timeout: seconds) {
            XCTFail("\(name) is not on the screen, which has:\n\(app.debugDescription)", file: file, line: line)
        }
    }
    private func tap(_ name: String) { see(name); thing(name).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }
    private func fill(_ name: String, _ text: String) {
        tap(name)
        XCTAssert(app.keyboards.firstMatch.waitForExistence(timeout: 5), "no keyboard for \(name)")
        // A fresh simulator can put the QuickPath lesson over the first keyboard.
        // Use its own copy to identify it before ever pressing Continue.
        let lesson = app.staticTexts["Speed up your typing by sliding your finger across the letters to compose a word."]
        if lesson.waitForExistence(timeout: name == "Server" ? 2 : 1) {
            app.buttons["Continue"].firstMatch.tap()
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: lesson)
            wait(for: [gone], timeout: 5)
        }
        app.typeText(text)
    }
    private func picture(_ name: String, _ shot: XCUIScreenshot = XCUIScreen.main.screenshot()) {
        let a = XCTAttachment(screenshot: shot)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    // A name in VoiceOver alone does not show a sign on the screen. In particular the
    // two jumps can both read "10" with no arrows around them.
    private func checkSigns() throws {
        let shot = XCUIScreen.main.screenshot()
        picture("5 controls", shot)
        let image = try XCTUnwrap(shot.image.cgImage)
        let scale = CGFloat(image.width) / app.frame.width
        for name in ["Back", "Pause", "Back 10 seconds", "Forward 10 seconds"] {
            let frame = thing(name).frame.applying(CGAffineTransform(scaleX: scale, y: scale))
            let sign = try XCTUnwrap(image.cropping(to: frame), name)
            var gray = [UInt8](repeating: 0, count: 44 * 44)
            try gray.withUnsafeMutableBytes { bytes in
                let context = try XCTUnwrap(CGContext(data: bytes.baseAddress, width: 44, height: 44, bitsPerComponent: 8,
                    bytesPerRow: 44, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
                context.draw(sign, in: CGRect(x: 0, y: 0, width: 44, height: 44))
            }
            // Only the arrow reaches above or below the two digits.
            let end = name.contains("10") ? 16 : 22
            XCTAssertTrue(gray.prefix(44 * end).contains { $0 > 210 } || gray.suffix(44 * end).contains { $0 > 210 }, name)
        }
    }

    func testSignInBrowseAndPlay() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        app.launch()
        see("Choose a server")
        picture("0 servers")
        tap("Add server")
        fill("Server", try XCTUnwrap(env["PEEBEE_SERVER"]))
        fill("Name", try XCTUnwrap(env["PEEBEE_USER"]))
        fill("Password", try XCTUnwrap(env["PEEBEE_PASS"]))
        picture("1 typed")
        app.typeText("\n")
        see("Movies", 20)
        sleep(2)
        picture("2 home")

        tap("Movies")
        see("Long Drift")
        sleep(2)
        picture("3 library")
        tap("Long Drift")
        see("Play")
        see("Resume from 2:40")
        sleep(1)
        picture("4 film")

        let first = thing("Resume from 2:40").frame
        let second = thing("Play").frame
        let mark = thing("Mark watched").frame
        tap("Mark watched")
        see("Undo")
        see("Mark unwatched")
        picture("4b watched")
        XCTAssertEqual(thing("Play").frame, first)
        XCTAssertEqual(thing("Undo").frame, second)
        XCTAssertEqual(thing("Mark unwatched").frame, mark)
        tap("Undo")
        see("Resume from 2:40")
        picture("4c restored")

        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(1)
        see("Resume from 2:40")
        picture("4d landscape")
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        for name in ["Resume from 2:40", "Play", "Mark watched"] {
            let button = thing(name).frame
            XCTAssertGreaterThanOrEqual(button.height, 44, name)
            XCTAssertTrue(app.frame.contains(button), name)
        }
        XCUIDevice.shared.orientation = .portrait
        sleep(1)
        see("Resume from 2:40")
        tap("Resume from 2:40")
        see("Pause", 30)
        try checkSigns()
        tap("Pause")
        see("Play")
        picture("5b paused")
        tap("Play")
        see("Pause", 30)
        sleep(4)
        picture("5 playing")

        // The sign-in is remembered.
        app.terminate()
        app.launch()
        see("Movies", 20)
        picture("6 started again")

        tap("Movies")
        tap("Blue Reef")
        see("Play")
        sleep(1)
        picture("7 first play")
    }
}
