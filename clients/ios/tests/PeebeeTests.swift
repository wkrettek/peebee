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
    private func media(_ path: String, _ expected: String) throws {
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PEEBEE_HOLD"])
        let url = try XCTUnwrap(URL(string: base + path))
        let done = expectation(description: "media server \(path)")
        URLSession.shared.dataTask(with: url) { data, _, _ in
            XCTAssertEqual(data, Data(expected.utf8))
            done.fulfill()
        }.resume()
        wait(for: [done], timeout: 12)
    }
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

    private func brightness(_ image: CGImage) throws -> [UInt8] {
        var gray = [UInt8](repeating: 0, count: 44 * 44)
        try gray.withUnsafeMutableBytes { bytes in
            let context = try XCTUnwrap(CGContext(data: bytes.baseAddress, width: 44, height: 44, bitsPerComponent: 8,
                bytesPerRow: 44, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: 44, height: 44))
        }
        return gray
    }

    // A name in VoiceOver alone does not show a sign on the screen. In particular the
    // two jumps can both read "10" with no arrows around them.
    private func checkSigns() throws {
        let shot = XCUIScreen.main.screenshot()
        picture("5 controls", shot)
        let image = try XCTUnwrap(shot.image.cgImage)
        let scale = CGFloat(image.width) / app.frame.width
        for name in ["Back", "Pause", "Back 10 seconds", "Forward 10 seconds", "Full screen"] {
            let frame = thing(name).frame.applying(CGAffineTransform(scaleX: scale, y: scale))
            let sign = try XCTUnwrap(image.cropping(to: frame), name)
            let gray = try brightness(sign)
            // Only the arrow reaches above or below the two digits.
            let end = name.contains("10") ? 16 : 22
            XCTAssertTrue(gray.prefix(44 * end).contains { $0 > 210 } || gray.suffix(44 * end).contains { $0 > 210 }, name)
        }
    }

    private func waitForLandscape(_ landscape: Bool) {
        let rotated = NSPredicate { _, _ in (self.app.frame.width > self.app.frame.height) == landscape }
        wait(for: [XCTNSPredicateExpectation(predicate: rotated, object: app)], timeout: 5)
    }

    // APP-56: a hold stops a drag. A flick coasts until a touch stops it.
    private func checkScrolling() {
        func heading() -> CGFloat {
            let title = thing("Everything")
            XCTAssertTrue(title.exists)
            return title.frame.minY
        }
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.75))
        func drag(_ dy: CGFloat, hold: Double = 0, speed: CGFloat = 400) {
            start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: dy)),
                        withVelocity: XCUIGestureVelocity(rawValue: speed), thenHoldForDuration: hold)
        }
        let initial = heading()
        drag(-64, hold: 0.2)
        let held = heading()
        XCTAssertEqual(initial - held, 64, accuracy: 3)
        drag(-64)
        sleep(2)
        let coasted = heading()
        XCTAssertGreaterThan(held - coasted, 120)
        // Start the reverse flick at a known position so the heading comes back into view.
        drag(app.frame.height * 0.15 - coasted, hold: 0.2)
        drag(110, speed: 1150)
        start.tap()
        let stopped = heading()
        XCTAssertLessThan(stopped, initial - 2)
        sleep(1)
        XCTAssertEqual(heading(), stopped, accuracy: 2)
    }

    // APP-56: hold, slow release just before halfway, then flick to the next poster.
    private func checkCarousel() {
        let top = thing("Recently added").frame.maxY
        let bottom = thing("Everything").frame.minY
        let cards = app.buttons.allElementsBoundByIndex.filter {
            let frame = $0.frame
            return frame.minY > top && frame.maxY <= bottom && frame.height > 100
        }.sorted { $0.frame.minX < $1.frame.minX }
        XCTAssertGreaterThanOrEqual(cards.count, 2)
        let first = cards[0].frame
        let next = thing(cards[1].label)
        let second = next.frame
        let start = next.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let pitch = second.minX - first.minX
        func swipe(_ distance: CGFloat, speed: XCUIGestureVelocity, hold: Double = 0, target: CGRect) {
            let end = start.withOffset(CGVector(dx: -distance, dy: 6))
            start.press(forDuration: 0.1, thenDragTo: end, withVelocity: speed, thenHoldForDuration: hold)
            let aligned = NSPredicate { _, _ in
                let frame = next.frame
                return abs(frame.minX - target.minX) < 1 && abs(frame.maxX - target.maxX) < 1
            }
            wait(for: [XCTNSPredicateExpectation(predicate: aligned, object: next)], timeout: 3)
            XCTAssertEqual(next.frame.minY, first.minY, accuracy: 1)
        }
        swipe(pitch * 0.4, speed: .fast, hold: 0.2, target: second)
        swipe(pitch * 0.5 - 3, speed: XCUIGestureVelocity(rawValue: 60), target: second)
        swipe(pitch * 0.4, speed: .fast, target: first)
    }

    // The last keyboard-sized frame can stretch even while UIKit reports normal hit targets.
    private func checkSignInSize() throws {
        let frame = thing("Sign in").frame
        let shot = XCUIScreen.main.screenshot()
        picture("1 closed", shot)
        let image = try XCTUnwrap(shot.image.cgImage)
        let scale = CGFloat(image.width) / app.frame.width
        let x = (frame.minX + frame.width / 4) * scale
        let strip = try XCTUnwrap(image.cropping(to: CGRect(x: x.rounded(), y: 0, width: 1, height: CGFloat(image.height))))
        var pixels = [UInt8](repeating: 0, count: image.height * 4)
        try pixels.withUnsafeMutableBytes { bytes in
            let context = try XCTUnwrap(CGContext(data: bytes.baseAddress, width: 1, height: image.height, bitsPerComponent: 8,
                bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(strip, in: CGRect(x: 0, y: 0, width: 1, height: image.height))
        }
        let button = (0..<image.height).filter { pixels[4 * $0] > 200 && pixels[4 * $0 + 2] < 140 }
        XCTAssertEqual(CGFloat(button.count) / scale, frame.height, accuracy: 2)
        XCTAssertEqual(CGFloat(try XCTUnwrap(button.first)) / scale, frame.minY, accuracy: 2)
    }

    // APP-27: one native menu switches between server tracks while the film stays paused.
    private func checkTracks(_ system: XCUIElement) throws {
        let menu = system.buttons.matching(NSPredicate(format: "label == 'Subtitles'"))
        XCTAssertEqual(menu.count, 1)
        let button = menu.firstMatch
        func choose(_ language: String) {
            button.tap()
            let rows = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", language))
            let row = rows.firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 4), app.debugDescription)
            XCTAssertEqual(rows.count, 1, "Expected one entry for this fixture's \(language) track")
            picture("Tracks \(language)")
            row.tap()
            let selected = NSPredicate(format: "value CONTAINS[c] %@", language)
            wait(for: [XCTNSPredicateExpectation(predicate: selected, object: button)], timeout: 5)
        }
        choose("Spanish")
        see("En la orilla", 5)
        choose("French")
        see("Sur la rive", 5)
        XCTAssertGreaterThan(thing("Sur la rive").frame.minY, app.frame.midY)
        picture("Plain caption")
        choose("English")
        let positioned = NSPredicate { _, _ in
            guard let image = XCUIScreen.main.screenshot().image.cgImage else { return false }
            let w = image.width, h = image.height
            let row = h / 2 - w * 9 / 32 + w / 40
            return [0.06, 0.77].allSatisfy { x in
                let area = CGRect(x: Int(Double(w) * x), y: row, width: w / 6, height: w / 10)
                guard let crop = image.cropping(to: area), let values = try? self.brightness(crop) else { return false }
                return values.contains { $0 > 140 }
            }
        }
        wait(for: [XCTNSPredicateExpectation(predicate: positioned, object: system)], timeout: 5)
        picture("Positioned titles")
        XCUIDevice.shared.orientation = .landscapeLeft
        waitForLandscape(true)
        picture("Landscape titles")
        button.tap()
        tap("Off")
        XCTAssertTrue(system.buttons["Play"].firstMatch.exists)
        XCTAssertEqual(button.value as? String, "Off")
        XCUIDevice.shared.orientation = .portrait
        waitForLandscape(false)
    }

    func testSignInBrowseAndPlay() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        app.launch()
        see("Choose a server")
        picture("0 servers")
        tap("Add server")
        // APP-56: a short edge drag preserves both the form and its keyboard.
        fill("Name", "swipe")
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.25))
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: 40, dy: 0)),
                   withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertTrue(app.keyboards.firstMatch.exists)
        XCTAssertEqual(thing("Name").value as? String, "swipe")
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: 6, dy: 80)))
        XCTAssertTrue(thing("Sign in").exists)
        edge.press(forDuration: 0.05, thenDragTo: edge.withOffset(CGVector(dx: app.frame.width * 0.6, dy: 0)))
        see("Choose a server")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        tap("Add server")
        fill("Server", try XCTUnwrap(env["PEEBEE_SERVER"]))
        fill("Name", try XCTUnwrap(env["PEEBEE_USER"]))
        fill("Password", try XCTUnwrap(env["PEEBEE_PASS"]))
        XCTAssertTrue(app.secureTextFields["Password"].exists)
        picture("1 typed")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: 0.11)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        try checkSignInSize()
        tap("Password")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.typeText("\n")
        see("Movies", 20)
        sleep(2)
        picture("2 home")

        checkCarousel()
        checkScrolling()

        tap("Movies")
        see("Long Drift")
        sleep(2)
        picture("3 library")
        tap("Long Drift")
        see("Play")
        sleep(1)
        picture("4 film")
        let backX = thing("Back").frame.midX
        XCTAssertLessThan(backX, 64)
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.35))
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 40, dy: 0)),
                     withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertTrue(thing("Play").isHittable)
        middle.press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: app.frame.width * 0.45, dy: 0)))
        see("A Green Sea")
        tap("Long Drift")

        tap("Play")
        // APP-20: Close returns to the film page.
        let system = app.descendants(matching: .any)["PeebeeSystemPlayer"].firstMatch
        XCTAssertTrue(system.waitForExistence(timeout: 30))
        XCTAssertTrue(system.buttons["Pause"].firstMatch.waitForExistence(timeout: 10))
        system.buttons["Pause"].firstMatch.tap()
        see("Play")
        picture("5 system player")
        try checkTracks(system)
        // APP-760: both jumps land while paused. XCTest drags to approximate positions.
        let position = system.sliders["Position"].firstMatch
        position.adjust(toNormalizedSliderPosition: 0.75)
        XCTAssertEqual(position.normalizedSliderPosition, 0.75, accuracy: 0.08)
        position.adjust(toNormalizedSliderPosition: 0.25)
        XCTAssertEqual(position.normalizedSliderPosition, 0.25, accuracy: 0.08)
        XCTAssertTrue(system.buttons["Play"].firstMatch.exists)
        let close = system.buttons["Close"].firstMatch
        func details() {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.22, dy: 0.67))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -230)))
            see("Favourite", 5)
            XCTAssertLessThan(system.frame.maxY, thing("Favourite").frame.minY)
        }
        details()
        XCTAssertTrue(system.buttons["Play"].firstMatch.isHittable)
        XCTAssertEqual(position.normalizedSliderPosition, 0.25, accuracy: 0.08)
        XCUIDevice.shared.orientation = .landscapeLeft
        waitForLandscape(true)
        XCTAssertLessThanOrEqual(system.frame.maxX, thing("Back").frame.minX)
        picture("5 landscape details")
        XCUIDevice.shared.orientation = .portrait
        waitForLandscape(false)
        tap("Back")
        XCTAssertTrue(system.buttons["Play"].firstMatch.isHittable)
        let side = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.35))
        side.press(forDuration: 0.05, thenDragTo: side.withOffset(CGVector(dx: 40, dy: 0)),
                   withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertTrue(system.buttons["Play"].firstMatch.isHittable)
        side.press(forDuration: 0.05, thenDragTo: side.withOffset(CGVector(dx: app.frame.width * 0.65, dy: 0)))
        see("Favourite", 5)
        tap("Play")
        XCTAssertTrue(system.waitForExistence(timeout: 10))
        close.tap()
        see("Favourite", 5)
        tap("Back")
        tap("Back")

        // APP-20: the second episode's stream is delayed. Only Close is available until it starts.
        tap("Shows")
        tap("Fin Tales")
        see("Play")
        XCTAssertEqual(thing("Back").frame.midX, backX, accuracy: 1)
        let play = thing("Play").frame
        XCTAssertEqual(play.midX, app.frame.midX, accuracy: 1)
        XCTAssertGreaterThan(play.width, 120)
        picture("5 show")
        // A finger resting on a moving episode stops the list immediately, even if held.
        let season = thing("Season 1")
        let before = season.frame.minY
        let row = app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.8))
        row.press(forDuration: 0.1, thenDragTo: row.withOffset(CGVector(dx: 0, dy: -110)),
                  withVelocity: XCUIGestureVelocity(rawValue: 1150), thenHoldForDuration: 0)
        row.press(forDuration: 1.2)
        XCTAssertTrue(thing("Season 2").isHittable)
        XCTAssertLessThan(before - season.frame.minY, 520)
        picture("5 stopped show")
        app.swipeDown()
        tap("Play")
        let next = system.buttons["Next episode"].firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        let at = position.normalizedSliderPosition
        details()
        picture("5 playing episode details")
        let pinned = system.frame
        let actions = thing("Favourite").frame.minY
        let up = row.withOffset(CGVector(dx: 0, dy: -90))
        row.press(forDuration: 0.1, thenDragTo: up, withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertEqual(actions - thing("Favourite").frame.minY, 90, accuracy: 3)
        XCTAssertEqual(system.frame, pinned)
        up.press(forDuration: 0.1, thenDragTo: row, withVelocity: .slow, thenHoldForDuration: 0.2)
        tap("Fin Tales")
        see("Season 1")
        XCTAssertLessThan(system.frame.width, app.frame.width * 0.6)
        picture("5 playing over the show")
        let mini = system.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        mini.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.2)))
        XCTAssertLessThan(system.frame.midY, app.frame.midY)
        row.press(forDuration: 0.1, thenDragTo: row.withOffset(CGVector(dx: 0, dy: -350)), withVelocity: .fast, thenHoldForDuration: 0.2)
        XCTAssertTrue(thing("Season 2").isHittable)
        system.tap()
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(position.normalizedSliderPosition, at)
        next.tap()
        XCTAssertTrue(position.waitForNonExistence(timeout: 2))
        XCTAssertTrue(close.isHittable)
        XCTAssertTrue(system.buttons["Pause"].firstMatch.waitForExistence(timeout: 10))
        details()
        tap("Fin Tales")
        tap("Play The Bay")
        XCTAssertTrue(system.buttons["Pause"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(system.frame.width, app.frame.width * 0.95)
        details()
        close.tap()
        see("Season 1")
        XCTAssertLessThan(thing("Back").frame.maxY, app.frame.height * 0.2)
        tap("Back")
        tap("Back")

        // APP-4730: the server withholds the resume segment after preparation.
        if #available(iOS 26, *) {
            try media("/resume", "ready")
            tap("Movies")
            tap("Deep Trench")
            see("Resume from 2:03")
            try media("/remux", "held")
            tap("Resume from 2:03")
            XCTAssertTrue(system.buttons["Pause"].firstMatch.waitForExistence(timeout: 5))
            XCTAssertEqual(position.normalizedSliderPosition, 123.0 / 360.0, accuracy: 0.02)
            close.tap()
            tap("Back")
            tap("Back")
        }

        // Peebee controls are an explicit choice, including after a relaunch.
        tap("Settings")
        if !thing("Use Peebee player").isHittable { app.swipeUp() }
        tap("Use Peebee player")
        tap("Back")
        tap("Movies")
        tap("Long Drift")
        tap("Play")
        see("Pause", 30)
        try checkSigns()
        // Pause is already visible. A second wait can outlast the controls.
        thing("Pause").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        see("Play")
        see("Speed")
        details()
        system.buttons["Expand video"].firstMatch.tap()
        see("Speed")
        XCTAssertTrue(thing("Play").isHittable)
        tap("Full screen")
        see("Leave full screen")
        waitForLandscape(true)
        picture("5 landscape")
        // In landscape the camera cutout can cover the middle of either side.
        let edges = [CGVector(dx: 0.5, dy: 0.978), CGVector(dx: 0.02, dy: 0.25), CGVector(dx: 0.98, dy: 0.25)]
        for (edge, wake) in zip(edges, [thing("Position"), thing("iOS player"), app]) {
            tap("Speed")
            see("1× Normal")
            app.coordinate(withNormalizedOffset: edge).tap()
            XCTAssertTrue(thing("1× Normal").waitForNonExistence(timeout: 3), "Menu stayed open after tapping \(edge)")
            // Long Drift is solid navy. VoiceOver can still find Play after its icon disappears.
            let gray = try brightness(XCTUnwrap(thing("Play").screenshot().image.cgImage))
            XCTAssertLessThanOrEqual(try XCTUnwrap(gray.max()) - XCTUnwrap(gray.min()), 1, "Play is still visible")
            let position = try XCTUnwrap(thing("Position").value as? String)
            wake.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            XCTAssertFalse(system.exists)
            XCTAssertEqual(thing("Position").value as? String, position)
        }
        see("Play")
        tap("Leave full screen")
        see("Full screen")
        waitForLandscape(false)

        // A clock can advance without a picture. Check the pixels after a fresh resume.
        tap("Position")
        tap("Full screen")
        waitForLandscape(true)
        tap("iOS player")
        XCTAssertTrue(system.waitForExistence(timeout: 5))
        see("Play")
        close.tap()
        waitForLandscape(false)
        let resume = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Resume from'")).firstMatch
        XCTAssertTrue(resume.waitForExistence(timeout: 10))
        resume.tap()
        // Pause and the player switch appear together. Two 1 s polls can miss the 3 s window.
        if !thing("Pause").exists { see("Pause", 30) }
        thing("iOS player").tap()
        let pause = system.descendants(matching: .any).matching(NSPredicate(format: "label == 'Pause'")).firstMatch
        XCTAssertTrue(pause.waitForExistence(timeout: 30), "Pause is missing from the iOS player.\n\(app.debugDescription)")
        sleep(4)
        let shot = XCUIScreen.main.screenshot()
        picture("5 playing", shot)
        // Long Drift is solid navy. Measure the picture between the two black margins.
        let image = try XCTUnwrap(shot.image.cgImage)
        var column = [UInt8](repeating: 0, count: image.height * 4)
        try column.withUnsafeMutableBytes { bytes in
            let context = try XCTUnwrap(CGContext(data: bytes.baseAddress, width: 1, height: image.height,
                bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: image.height))
        }
        let navy = (0..<image.height).filter { column[4 * $0 + 2] > 80 && column[4 * $0] < 30 }
        let top = try XCTUnwrap(navy.first)
        let bottom = image.height - 1 - (try XCTUnwrap(navy.last))
        XCTAssertEqual(top, bottom, accuracy: 3)

        // The sign-in is remembered.
        app.terminate()
        app.launch()
        see("Movies", 20)
        picture("6 started again")

        // APP-4730: reload a direct file from disk after losing the media connection.
        tap("Movies")
        tap("A Green Sea")
        see("Play")
        try media("/", "held")
        app.terminate()
        app.launch()
        tap("Movies")
        tap("A Green Sea")
        tap("Play")
        see("Pause", 5)
        let cached = XCUIScreen.main.screenshot()
        picture("7 cached", cached)
        let screen = try XCTUnwrap(cached.image.cgImage)
        let center = try XCTUnwrap(screen.cropping(to: CGRect(x: screen.width / 2, y: screen.height / 2, width: 1, height: 1)))
        var pixel = [UInt8](repeating: 0, count: 4)
        try pixel.withUnsafeMutableBytes { bytes in
            let c = try XCTUnwrap(CGContext(data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            c.draw(center, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        }
        XCTAssertTrue(pixel[1] > 80 && pixel[0] < 50 && pixel[2] < 50, "Expected green video, got \(pixel)")
    }
}
