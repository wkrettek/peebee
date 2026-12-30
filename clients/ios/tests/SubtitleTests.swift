import XCTest

final class SubtitleTests: XCTestCase {
    func testOverlappingLines() {
        let text = ["A\n B ", "B\r\nC", "A"]
        XCTAssertEqual(subtitleText(text), "A\nB\nC")
    }

    func testSimultaneousFragments() {
        let words = (1...18).map { "tile\($0)" }
        XCTAssertEqual(subtitleText(words), words.joined(separator: " "))
    }

    func testPosition() {
        let portrait = CGRect(x: 0, y: 62, width: 402, height: 778)
        let landscape = CGRect(x: 62, y: 0, width: 750, height: 381)
        let words = CGSize(width: 350, height: 48)
        for safe in [portrait, landscape] {
            for height in [170, 302, 800] {
                let video = CGRect(x: 0, y: safe.midY - CGFloat(height) / 2, width: safe.width, height: CGFloat(height))
                let frame = subtitleFrame(safe: safe, video: video, size: words)
                XCTAssertTrue(safe.contains(frame))
                XCTAssertEqual(frame.midX, safe.midX)
                if safe == portrait && height < 800 {
                    XCTAssertEqual(frame.minY, video.maxY + 16)
                } else {
                    XCTAssertEqual(frame.maxY, safe.maxY - 96)
                }
            }
        }
    }
}
