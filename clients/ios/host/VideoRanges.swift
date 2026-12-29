import AVFoundation
import CryptoKit

/// The index and the start of one direct file. AVFoundation chooses the bytes for a seek.
final class VideoRanges: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate, @unchecked Sendable {
    private static let queue = DispatchQueue(label: "Peebee.starts", qos: .userInitiated)
    private static let active = NSHashTable<VideoRanges>.weakObjects()
    private static let folder = URL.cachesDirectory.appending(path: "PeebeeStarts")
    private static let page: Int64 = 256 << 10
    private static let budget: Int64 = 24 << 20
    // Leave room for the file index and the keyframe before a high-bitrate seek.
    private static let window: Int64 = 20 << 20
    private static var room: Int64 = 0
    private static let http: URLSession = {
        let callbacks = OperationQueue()
        callbacks.maxConcurrentOperationCount = 1
        callbacks.underlyingQueue = queue
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        return URLSession(configuration: config, delegate: nil, delegateQueue: callbacks)
    }()

    private final class Transfer {
        let request: AVAssetResourceLoadingRequest
        let span: Range<Int64>
        let live: Bool
        var next: Int64, bytes = Data()

        init(_ request: AVAssetResourceLoadingRequest, _ span: Range<Int64>, live: Bool) {
            self.request = request
            self.span = span
            self.live = live
            next = span.lowerBound
        }
    }

    let asset: AVURLAsset
    private let url: URL, key: String, type: AVFileType, size: Int64
    private var requests: [AVAssetResourceLoadingRequest] = []
    private var transfers: [URLSessionDataTask: Transfer] = [:]
    private var pages: [(base: Int64, bytes: Data)] = []
    private var coverage: NSKeyValueObservation?, readiness: NSKeyValueObservation?
    private var remaining = VideoRanges.budget
    private var anchor: Int64?, ahead: Int64 = 0
    private var allowed = false, playing = false, closed = false, buffered = false

    init(url: URL, tag: String, size: Int64, container: String) {
        self.url = url
        self.size = size
        type = container.lowercased() == "mov" ? .mov : .mp4
        let identity = Data("\(url.absoluteString)\n\(tag)\n\(size)".utf8)
        key = SHA256.hash(data: identity).map { String(format: "%02x", $0) }.joined()
        asset = AVURLAsset(url: URL(string: "peebee://local/\(key).\(type == .mov ? "mov" : "mp4")")!)
        super.init()
        Self.queue.async { Self.active.add(self) }
        asset.resourceLoader.setDelegate(self, queue: Self.queue)
    }

    func prepare(_ item: AVPlayerItem, at: Double, duration: Double) {
        if duration.isFinite && duration > 0 {
            let estimate = Double(size) * 11 / duration
            Self.queue.async { self.ahead = max(Self.page, Int64(min(estimate, Double(Self.window)))) }
        }
        let end = duration.isFinite && duration > 0 ? duration - 0.1 : .infinity
        let report: (AVPlayerItem) -> Void = { [weak self] item in
            guard item.status == .readyToPlay else { return }
            let span = item.loadedTimeRanges.map(\.timeRangeValue).first { $0.start.seconds <= at + 0.1 && $0.end.seconds >= at }
            let seconds = (span?.end.seconds ?? at) - at
            Self.queue.async { [weak self] in self?.progress(seconds, end: at + seconds >= end) }
        }
        coverage = item.observe(\.loadedTimeRanges) { item, _ in report(item) }
        readiness = item.observe(\.status) { item, _ in report(item) }
    }

    // The average bitrate can underestimate a busy scene. Extend the window using the measured rate.
    private func progress(_ seconds: Double, end: Bool) {
        guard !playing && !closed && !buffered else { return }
        if end || seconds >= 10 { buffered = true; return }
        guard let anchor, requests.contains(where: { ($0.dataRequest?.currentOffset ?? 0) - anchor >= ahead }) else { return }
        ahead = Int64(min(Double(Self.window), Double(ahead) * 10.5 / max(seconds, 0.5)))
        serve()
    }

    func allowPreload(_ allowed: Bool) {
        Self.queue.async {
            guard !self.playing, !self.closed else { return }
            self.allowed = allowed
            if allowed { self.serve() } else { self.cancelTransfers() }
        }
    }

    func play() {
        coverage = nil
        readiness = nil
        Self.queue.async {
            self.playing = true
            self.serve()
        }
    }

    func cancel() { Self.queue.async { self.stop() } }
    static func clear() {
        queue.async {
            for reader in active.allObjects { reader.stop() }
            room = 0
            try? FileManager.default.removeItem(at: folder)
        }
    }

    private func cancelTransfers() {
        for task in transfers.keys { task.cancel() }
        transfers.removeAll()
    }

    private func stop() {
        closed = true
        cancelTransfers()
        for request in requests { request.finishLoading(with: URLError(.cancelled)) }
        requests.removeAll()
    }

    func resourceLoader(_ loader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        guard !closed, request.request.url == asset.url, size > 0 else { return false }
        if let info = request.contentInformationRequest {
            info.contentType = type.rawValue
            info.contentLength = size
            info.isByteRangeAccessSupported = true
        }
        if let data = request.dataRequest {
            guard data.requestedOffset >= 0, data.currentOffset >= data.requestedOffset else { return false }
            // The first large read after loading the index locates the saved position.
            if ahead > 0 && anchor == nil && (data.requestsAllDataToEndOfResource || data.requestedLength > 1 << 20) {
                anchor = data.requestedOffset
            }
            requests.append(request)
            serve()
        } else { request.finishLoading() }
        return true
    }

    func resourceLoader(_ loader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
        requests.removeAll { $0 === request }
        for (task, transfer) in transfers where transfer.request === request {
            transfers[task] = nil
            task.cancel()
        }
        serve()
    }

    private func serve() {
        for request in requests {
            guard let data = request.dataRequest, !transfers.values.contains(where: { $0.request === request }) else { continue }
            deliver(data)
            if data.currentOffset >= end(data) {
                requests.removeAll { $0 === request }
                request.finishLoading()
            } else if transfers.count < 2 && !transfers.values.contains(where: { $0.span.contains(data.currentOffset) }) {
                fetch(request, data)
            }
        }
    }

    private func end(_ data: AVAssetResourceLoadingDataRequest) -> Int64 {
        if data.requestsAllDataToEndOfResource { return size }
        return data.requestedOffset + min(size - data.requestedOffset, Int64(data.requestedLength))
    }

    private func deliver(_ data: AVAssetResourceLoadingDataRequest) {
        let limit = end(data)
        while data.currentOffset < limit {
            let offset = data.currentOffset
            let base = offset / Self.page * Self.page
            guard let page = read(base) else { break }
            let start = Int(offset - base), count = min(Int(limit - offset), page.count - start)
            data.respond(with: page[start..<(start + count)])
        }
    }

    private func fetch(_ request: AVAssetResourceLoadingRequest, _ data: AVAssetResourceLoadingDataRequest) {
        let offset = data.currentOffset, end = end(data)
        let base = offset / Self.page * Self.page
        let span: Range<Int64>
        if playing {
            span = offset..<(offset + min(end - offset, 8 << 20))
        } else {
            guard allowed && remaining > 0 else { return }
            var bytes = min(size - base, 1 << 20)
            if ahead > 0 {
                if !data.requestsAllDataToEndOfResource && data.requestedLength <= 1 << 20 {
                    bytes = end - base
                    if let anchor, base < anchor && anchor - base <= 4 << 20 { bytes = max(bytes, anchor - base) }
                } else {
                    // Skip the gap that progressive loading requests between the index and a deep seek.
                    guard !buffered, let anchor, offset >= anchor && offset - anchor < ahead else { return }
                    bytes = ahead - (base - anchor)
                }
            }
            var limit = base + min(size - base, remaining, (bytes + Self.page - 1) / Self.page * Self.page)
            for page in stride(from: base + Self.page, to: limit, by: Int(Self.page)) {
                if pages.contains(where: { $0.base == page }) || FileManager.default.fileExists(atPath: file(page).path) { limit = page; break }
            }
            span = base..<limit
            remaining -= limit - base
        }
        var r = URLRequest(url: url)
        r.allowsCellularAccess = playing
        r.allowsExpensiveNetworkAccess = playing
        r.allowsConstrainedNetworkAccess = playing
        r.setValue("bytes=\(span.lowerBound)-\(span.upperBound - 1)", forHTTPHeaderField: "Range")
        let task = Self.http.dataTask(with: r)
        task.delegate = self
        transfers[task] = Transfer(request, span, live: playing)
        task.resume()
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let span = transfers[dataTask]?.span, let reply = response as? HTTPURLResponse, reply.statusCode == 206,
              reply.value(forHTTPHeaderField: "Content-Range") == "bytes \(span.lowerBound)-\(span.upperBound - 1)/\(size)"
        else { return completionHandler(.cancel) }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let t = transfers[dataTask] else { return }
        guard data.count <= t.span.upperBound - t.next else { return dataTask.cancel() }
        t.next += Int64(data.count)
        if t.live {
            t.request.dataRequest?.respond(with: data)
            return
        }
        t.bytes.append(data)
        var base = t.next - Int64(t.bytes.count)
        while base < t.next {
            let length = Int(min(Self.page, size - base))
            guard t.bytes.count >= length else { break }
            let page = Data(t.bytes.prefix(length))
            t.bytes.removeFirst(length)
            remember(base, page)
            try? save(base, page)
            base += Int64(length)
        }
        if let target = t.request.dataRequest { deliver(target) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let dataTask = task as? URLSessionDataTask, let t = transfers.removeValue(forKey: dataTask) else { return }
        if error != nil || t.next != t.span.upperBound {
            requests.removeAll { $0 === t.request }
            t.request.finishLoading(with: error ?? URLError(.badServerResponse))
        }
        serve()
    }

    private func file(_ base: Int64) -> URL { Self.folder.appending(path: "\(key)-\(base)") }

    private func remember(_ base: Int64, _ data: Data) {
        if pages.count == 8 { pages.removeFirst() }
        pages.append((base, data))
    }

    private func read(_ base: Int64) -> Data? {
        if let page = pages.first(where: { $0.base == base }) { return page.bytes }
        let path = file(base)
        let length = Int(min(Self.page, size - base))
        guard let data = try? Data(contentsOf: path, options: .mappedIfSafe),
              data.count == length + SHA256.Digest.byteCount else { return nil }
        let body = data.prefix(length)
        guard SHA256.hash(data: body) == data.suffix(SHA256.Digest.byteCount) else { return nil }
        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: path.path)
        remember(base, body)
        return body
    }

    private func save(_ base: Int64, _ page: Data) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        // Reserve space in batches. Include a block for the checksum and filesystem rounding.
        let cost = Self.page + 16384
        if Self.room < cost {
            let keys: Set<URLResourceKey> = [.totalFileAllocatedSizeKey, .contentModificationDateKey]
            let files = try fm.contentsOfDirectory(at: Self.folder, includingPropertiesForKeys: Array(keys))
            var used: Int64 = 0
            let entries = try files.map { path in
                let values = try path.resourceValues(forKeys: keys)
                let bytes = max(Int64(values.totalFileAllocatedSize ?? 0), cost)
                used += bytes
                return (path, bytes, values.contentModificationDate ?? .distantPast)
            }
            Self.room = (256 << 20) - used
            if Self.room < cost {
                for (path, bytes, _) in entries.sorted(by: { $0.2 < $1.2 }) {
                    try fm.removeItem(at: path)
                    Self.room += bytes
                    if Self.room >= Self.budget { break }
                }
            }
        }
        try (page + Data(SHA256.hash(data: page))).write(to: file(base), options: .atomic)
        Self.room -= cost
    }
}
