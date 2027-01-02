import AVFoundation
import UniformTypeIdentifiers

/// A Jellyfin master can offer both the original HDR video and several SDR encodes.
final class Remux: Sendable {
    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    // Jellyfin starts a different remux when the User-Agent changes.
    static let agent = "Peebee"
    private static let http: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 8
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()
    private let master: URL
    private let media: URLComponents
    private let codec: String
    private let hdr: Bool
    private let release: URLRequest
    @MainActor private var primer: Task<Void, Never>?

    init?(_ address: String, original: [String: Any]?) {
        guard let original, let video = original["codec"] as? String,
              let codec = ["hevc": "hvc1", "h264": "avc1", "av1": "av01"][video],
              let hdr = original["hdr"] as? Bool, let audio = original["audio"] as? Bool,
              let master = URL(string: address), master.lastPathComponent == "master.m3u8",
              let parts = URLComponents(url: master, resolvingAgainstBaseURL: true),
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              let query = parts.queryItems, Set(query.map { $0.name.lowercased() }).count == query.count else { return nil }
        #if os(iOS) && !targetEnvironment(simulator)
        if hdr && !AVPlayer.eligibleForHDRPlayback { return nil }
        #endif
        let dir = master.deletingLastPathComponent().deletingLastPathComponent()
        var values: [String: String] = [:]
        for item in query {
            guard let value = item.value, !value.isEmpty else { return nil }
            values[item.name.lowercased()] = value
        }
        guard dir.lastPathComponent.lowercased() == "videos", values["segmentcontainer"] == "mp4",
              values["videocodec"]?.split(separator: ",").contains(Substring(video)) == true,
              values["audiocodec"] != nil,
              values["subtitlestreamindex"] == nil || values["subtitlemethod"]?.lowercased() != "encode",
              ["ContainerNotSupported", "VideoCodecTagNotSupported"].contains(values["transcodereasons"]),
              ["allowvideostreamcopy", "allowaudiostreamcopy", "enableautostreamcopy"].allSatisfy({ (values[$0] ?? "true").lowercased() == "true" }),
              values["mediasourceid"] != nil, values["tag"] != nil,
              let device = values["deviceid"], let session = values["playsessionid"],
              let key = values["apikey"] else { return nil }
        self.master = master
        self.codec = codec
        self.hdr = hdr
        var variant = parts
        variant.path = String(parts.path.dropLast("master.m3u8".count)) + "main.m3u8"
        variant.queryItems = query.map { $0.name.lowercased() == "audiocodec" ? URLQueryItem(name: $0.name, value: audio ? "copy" : "aac") : $0 }
        media = variant
        var end = parts
        end.path = dir.path + "/ActiveEncodings"
        end.queryItems = [URLQueryItem(name: "deviceId", value: device), URLQueryItem(name: "playSessionId", value: session)]
        end.percentEncodedQuery = end.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = end.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 5)
        request.httpMethod = "DELETE"
        request.setValue("MediaBrowser Token=\"\(key)\"", forHTTPHeaderField: "Authorization")
        release = request
    }

    private func list(_ url: URL, limit: Int) async -> [Substring] {
        let request = URLRequest(url: url, timeoutInterval: url == master ? 3 : 8)
        guard let (data, response) = try? await Self.http.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, response.url == url,
              data.count <= limit, let text = String(data: data, encoding: .utf8) else { return [] }
        let lines = text.split(whereSeparator: \.isNewline)
        return lines.first == "#EXTM3U" ? lines : []
    }

    // AVFoundation can omit the original from its variants before the first picture.
    func playlist() async -> URL? {
        let lines = await list(master, limit: 256 << 10)
        for (info, path) in zip(lines, lines.dropFirst()) where info.hasPrefix("#EXT-X-STREAM-INF:") {
            guard !info.contains("AUDIO="), !info.contains("VIDEO="), info.contains("CODECS=\"\(codec)."),
                  hdr == (info.contains("VIDEO-RANGE=PQ") || info.contains("VIDEO-RANGE=HLG")),
                  let url = URL(string: String(path), relativeTo: master)?.absoluteURL,
                  let parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
                  parts.user == nil, parts.password == nil, parts.fragment == nil,
                  parts.scheme == media.scheme, parts.host == media.host, parts.port == media.port,
                  parts.path == media.path, parts.queryItems == media.queryItems else { continue }
            return url
        }
        return nil
    }

    func load(_ url: URL) async -> Playlist? {
        Playlist(await list(url, limit: 4 << 20), from: url)
    }

    @MainActor func start(_ segment: URL) -> Task<Void, Never> {
        let task = Task.detached(priority: .userInitiated) {
            var request = URLRequest(url: segment, timeoutInterval: 0.5)
            request.setValue(Self.agent, forHTTPHeaderField: "User-Agent")
            request.setValue("bytes=0-0", forHTTPHeaderField: "Range")
            if let (bytes, response) = try? await Self.http.bytes(for: request) {
                bytes.task.cancel()
                if (response as? HTTPURLResponse)?.statusCode != 416 { return }
            }
            guard !Task.isCancelled else { return }
            request.setValue(nil, forHTTPHeaderField: "Range")
            request.timeoutInterval = 0.25
            if let (bytes, _) = try? await Self.http.bytes(for: request) { bytes.task.cancel() }
        }
        primer = task
        return task
    }

    @MainActor func cancelStart() {
        primer?.cancel()
        primer = nil
    }

    @MainActor func finish() {
        cancelStart()
        Self.http.dataTask(with: release).resume()
    }
}

/// Serve the checked VOD playlist from memory. AVPlayer fetches its media over HTTP as usual.
final class Playlist: NSObject, AVAssetResourceLoaderDelegate {
    @MainActor var waiting: Task<Void, Never>?
    let asset = AVURLAsset(url: URL(string: "peebee://local/\(UUID().uuidString).m3u8")!,
                           options: [AVURLAssetHTTPUserAgentKey: Remux.agent])
    private let body: Data
    private let pieces: [(end: Double, bytes: Range<Int>)]

    init?(_ lines: [Substring], from url: URL) {
        guard lines.contains("#EXT-X-PLAYLIST-TYPE:VOD"), lines.contains("#EXT-X-MEDIA-SEQUENCE:0"),
              lines.last == "#EXT-X-ENDLIST", let query = url.query,
              let base = URL(string: ".", relativeTo: url)?.absoluteString else { return nil }

        // Jellyfin appends the segment times to the selected variant's query.
        func address(_ line: Substring, _ index: Int) -> String? {
            let path = "hls1/main/\(index).mp4?\(query)"
            let full = line.hasPrefix("hls1/") ? base + line : URL(string: String(line), relativeTo: url)?.absoluteString
            guard let full, full.hasPrefix(base + path) else { return nil }
            let tail = full.dropFirst(base.count + path.count)
            if !tail.isEmpty {
                let values = tail.split(separator: "&", omittingEmptySubsequences: false)
                guard values.count == 3, values[0].isEmpty,
                      values[1].hasPrefix("runtimeTicks="), values[2].hasPrefix("actualSegmentLengthTicks=") else { return nil }
                for value in values.dropFirst() {
                    let digits = value.drop(while: { $0 != "=" }).dropFirst()
                    guard let ticks = UInt64(digits), digits == String(ticks), index <= 0 || ticks > 0 else { return nil }
                }
            }
            return full
        }

        var data = Data(), entries: [(Double, Range<Int>)] = []
        var end = 0.0, duration: Double?, header = false
        let map = "#EXT-X-MAP:URI=\""
        for line in lines {
            if line.hasPrefix(map) {
                guard !header, line.last == "\"", let link = address(line.dropFirst(map.count).dropLast(), -1) else { return nil }
                data.append(contentsOf: "\(map)\(link)\"".utf8)
                header = true
            } else if line.hasPrefix("#EXTINF:") {
                guard header, duration == nil, let value = line.dropFirst(8).split(separator: ",").first,
                      value.allSatisfy({ $0.isNumber || $0 == "." }),
                      let length = Double(value), length.isFinite, length > 0 else { return nil }
                duration = length
                data.append(contentsOf: line.utf8)
            } else if !line.hasPrefix("#") {
                guard let length = duration, let link = address(line, entries.count) else { return nil }
                let from = data.count
                data.append(contentsOf: link.utf8)
                end += length
                entries.append((end, from..<data.count))
                duration = nil
            } else {
                guard line == "#EXTM3U" || line == "#EXT-X-PLAYLIST-TYPE:VOD" || line == "#EXT-X-MEDIA-SEQUENCE:0" ||
                      line == "#EXT-X-ENDLIST" || line.hasPrefix("#EXT-X-VERSION:") || line.hasPrefix("#EXT-X-TARGETDURATION:") else { return nil }
                data.append(contentsOf: line.utf8)
            }
            data.append(10)
        }
        guard duration == nil, !entries.isEmpty else { return nil }
        pieces = entries
        body = data
        super.init()
        asset.resourceLoader.setDelegate(self, queue: .main)
    }

    // On Jellyfin, asking for the fMP4 header first starts a second remux at zero.
    func segment(at: Double) -> URL? {
        guard let n = pieces.firstIndex(where: { $0.end > at }), n > 0 else { return nil }
        return URL(string: String(decoding: body[pieces[n].bytes], as: UTF8.self))
    }

    func resourceLoader(_ loader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        guard request.request.url == asset.url else { return false }
        Task { @MainActor in
            await waiting?.value
            if !request.isCancelled { respond(to: request) }
        }
        return true
    }

    private func respond(to request: AVAssetResourceLoadingRequest) {
        if let info = request.contentInformationRequest {
            info.contentType = UTType.m3uPlaylist.identifier
            info.contentLength = Int64(body.count)
            info.isByteRangeAccessSupported = true
        }
        if let data = request.dataRequest {
            let start = Int(data.currentOffset)
            guard start >= 0, start <= body.count else { return request.finishLoading(with: URLError(.badServerResponse)) }
            let count = data.requestsAllDataToEndOfResource ? body.count - start : min(data.requestedLength, body.count - start)
            data.respond(with: body[start..<(start + count)])
        }
        request.finishLoading()
    }
}
