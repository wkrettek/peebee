// Uses the app as a person would, against a real server that e2e/ios.mjs starts. It finds things the
// way VoiceOver does, so it also checks that they can be found.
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
        app.typeText(text)
    }
    private func picture(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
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

        tap("Resume from 2:40")
        see("Pause", 30)
        sleep(2)
        picture("5 controls")
        sleep(2)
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
