import AVFoundation
import XCTest

// APP-4730. The test runner has its own cache, separate from the app under test.
final class VideoRangesTests: XCTestCase {
    private let folder = URL.cachesDirectory.appending(path: "PeebeeStarts")
    private let env = ProcessInfo.processInfo.environment

    private func reader(_ path: String) throws -> VideoRanges {
        let server = try XCTUnwrap(env["PEEBEE_HOLD"])
        let size = try XCTUnwrap(Int64(env["PEEBEE_SIZE"] ?? ""))
        let reader = VideoRanges(url: try XCTUnwrap(URL(string: server + path)), tag: "v1", size: size, container: "mp4")
        reader.allowPreload(true)
        return reader
    }

    private func files() -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    }

    override func tearDown() { VideoRanges.clear() }

    func testPartialOrWrongRange() async throws {
        VideoRanges.clear()
        for path in ["/wrong", "/cut", "/hold"] {
            let ranges = try reader(path)
            let loading = Task { try await ranges.asset.load(.duration) }
            if path == "/hold" {
                let pending = try XCTUnwrap(URL(string: try XCTUnwrap(env["PEEBEE_HOLD"]) + "/pending"))
                let (data, _) = try await URLSession.shared.data(from: pending)
                XCTAssertEqual(data, Data("partial".utf8))
                ranges.cancel()
            }
            let duration = try? await loading.value
            XCTAssertNil(duration, path)
            XCTAssertTrue(files().isEmpty, path)
        }
    }

    func testEvictAndRepair() async throws {
        VideoRanges.clear()
        let cleared = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in self.files().isEmpty }, object: nil)
        await fulfillment(of: [cleared], timeout: 3)
        let fm = FileManager.default
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        // One slot costs at least 256 KiB, even with a short last page.
        for i in 0..<1024 { try Data().write(to: folder.appending(path: "old-\(i)")) }
        let newest = folder.appending(path: "old-1023")
        let oldest = folder.appending(path: "old-0")
        try fm.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 60)], ofItemAtPath: newest.path)
        try fm.setAttributes([.modificationDate: Date.distantPast], ofItemAtPath: oldest.path)
        let ranges = try reader("/clip")
        _ = try await ranges.asset.load(.duration)
        XCTAssertFalse(fm.fileExists(atPath: oldest.path))
        XCTAssertTrue(fm.fileExists(atPath: newest.path))
        let page = try XCTUnwrap(files().first { !$0.lastPathComponent.hasPrefix("old-") })
        let original = try Data(contentsOf: page)
        var damaged = original
        damaged[0] ^= 1
        try damaged.write(to: page)
        let other = try reader("/clip")
        _ = try await other.asset.load(.duration)
        XCTAssertEqual(try Data(contentsOf: page), original)
    }
}
