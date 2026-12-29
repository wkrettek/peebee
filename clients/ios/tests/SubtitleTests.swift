import XCTest

final class SubtitleTests: XCTestCase {
    func testOverlappingLines() {
        let text = ["A\n B ", "B\r\nC", "A"].map { NSAttributedString(string: $0) }
        XCTAssertEqual(subtitleText(text), "A\nB\nC")
    }

    func testPosition() {
        let portrait = CGRect(x: 0, y: 62, width: 402, height: 778)
        let landscape = CGRect(x: 62, y: 0, width: 750, height: 381)
        let words = CGSize(width: 350, height: 48)
        for safe in [portrait, landscape] {
            for controls in [true, false] {
                for height in [170, 302, 800] {
                    let video = CGRect(x: 0, y: safe.midY - CGFloat(height) / 2, width: safe.width, height: CGFloat(height))
                    let frame = subtitleFrame(safe: safe, video: video, size: words, controls: controls)
                    XCTAssertTrue(safe.contains(frame))
                    XCTAssertEqual(frame.midX, safe.midX)
                    if safe == portrait && height < 800 {
                        XCTAssertEqual(frame.minY, video.maxY + 8)
                    } else {
                        XCTAssertEqual(frame.maxY, safe.maxY - (controls ? 96 : 16))
                    }
                }
            }
        }
    }
}
