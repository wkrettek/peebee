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
        let favourite = thing("Favourite").frame
        let list = thing("Add to a list").frame
        let actions = [first, second, mark, favourite, list]
        for (i, frame) in actions.enumerated() {
            XCTAssertGreaterThanOrEqual(frame.height, 44)
            XCTAssertGreaterThanOrEqual(frame.width, 44)
            XCTAssertTrue(app.frame.contains(frame))
            for other in actions.dropFirst(i + 1) {
                XCTAssertFalse(frame.intersects(other))
            }
        }
        tap("Mark watched")
        see("Undo")
        see("Mark unwatched")
        picture("4b watched")
        XCTAssertEqual(thing("Play").frame, first)
        XCTAssertEqual(thing("Undo").frame, second)
        XCTAssertEqual(thing("Mark unwatched").frame, mark)
        XCTAssertEqual(thing("Favourite").frame, favourite)
        XCTAssertEqual(thing("Add to a list").frame, list)
        tap("Undo")
        see("Resume from 2:40")
        picture("4c restored")
        let names = ["Resume from 2:40", "Play", "Mark watched", "Favourite", "Add to a list"]
        XCTAssertEqual(names.map { thing($0).frame }, actions)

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

        // Show the same film and artwork without a saved position.
        tap("Back")
        tap("Long Drift")
        tap("Mark watched")
        tap("Mark unwatched")
        see("Mark watched")
        tap("Back")
        tap("Long Drift")
        see("Play")
        sleep(1)
        XCTAssertFalse(thing("Undo").exists)
        let play = thing("Play").frame
        XCTAssertEqual(play.minX, first.minX, accuracy: 0.5)
        XCTAssertEqual(play.maxX, second.maxX, accuracy: 0.5)
        XCTAssertEqual(play.midX, app.frame.midX, accuracy: 0.5)
        picture("7b play")
        tap("Play")
        see("Pause", 30)
        tap("Pause")
        see("Play")
        picture("8 paused")
    }
}
