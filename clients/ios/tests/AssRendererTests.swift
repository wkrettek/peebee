import XCTest

#if canImport(Libass)
final class AssRendererTests: XCTestCase {
    func testKaraokeAndDialogueAfterSeek() throws {
        let script = #"""
        [Script Info]
        ScriptType: v4.00+
        PlayResX: 640
        PlayResY: 360
        [V4+ Styles]
        Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
        Style: Default,Arial,32,&H00FFFFFF,&H0000FF00,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1
        [Events]
        Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
        Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\an7\pos(50,30)\kf100}Sing{\kf100}ing
        Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\an7\pos(300,30)}Split
        Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\an7\pos(360,30)}line
        Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\an7\pos(50,80)}Translation
        Dialogue: 1,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\an7\pos(520,175)}Sign
        Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,Dialogue
        """#
        let renderer = try XCTUnwrap(AssRenderer(script: Data(script.utf8)))
        func red(_ x: Int, _ y: Int, _ width: Int) throws -> Int {
            let image = try XCTUnwrap(renderer.image)
            let data = try XCTUnwrap(image.dataProvider?.data)
            let pixels = try XCTUnwrap(CFDataGetBytePtr(data))
            var total = 0
            for row in y..<(y + 40) {
                for col in x..<(x + width) where renderer.rect.contains(CGPoint(x: col, y: row)) {
                    let offset = (row - Int(renderer.rect.minY)) * image.bytesPerRow
                    total += Int(pixels[offset + 4 * (col - Int(renderer.rect.minX))])
                }
            }
            return total
        }
        XCTAssertTrue(renderer.render(at: 100, width: 640, height: 360, scale: 1))
        let first = try red(50, 30, 120)
        XCTAssertGreaterThan(first, 0)
        for (x, y) in [(300, 30), (360, 30), (50, 80), (520, 175), (300, 310)] {
            XCTAssertGreaterThan(try red(x, y, 60), 0)
        }
        XCTAssertEqual(try red(0, 225, 640), 0)
        XCTAssertFalse(renderer.render(at: 100, width: 640, height: 360, scale: 1))
        XCTAssertTrue(renderer.render(at: 1750, width: 640, height: 360, scale: 1))
        XCTAssertGreaterThan(try red(50, 30, 120), first)
        XCTAssertTrue(renderer.render(at: 2000, width: 640, height: 360, scale: 1))
        XCTAssertNil(renderer.image)
        XCTAssertTrue(renderer.render(at: 100, width: 640, height: 360, scale: 1))
        XCTAssertEqual(try red(50, 30, 120), first)
    }
}
#endif
