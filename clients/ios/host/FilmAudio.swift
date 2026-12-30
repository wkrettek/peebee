import AVFoundation

enum FilmAudio {
    @MainActor static func select(_ sound: Int, in item: AVPlayerItem,
                                  audioCount: Int = 0, audioOrdinal: Int = -1) async -> Bool {
        if sound == -1 { return true }
        do {
            // AVFoundation can omit unsupported streams. Never shift a choice to another language.
            let tracks = try await item.asset.load(.tracks)
            let audio = tracks.filter { $0.mediaType == .audio }
            guard audioCount == 0 || audioCount == audio.count else { return false }
            let index: Int
            if audioOrdinal >= 0 {
                guard audio.indices.contains(audioOrdinal) else { return false }
                index = audioOrdinal
            } else {
                guard tracks.indices.contains(sound), let offset = audio.firstIndex(of: tracks[sound]) else { return false }
                index = offset
            }

            if let group = try await item.asset.loadMediaSelectionGroup(for: .audible),
               group.options.count == audio.count {
                let option = group.options[index]
                guard option.isPlayable else { return false }
                item.select(option, in: group)
                return item.currentMediaSelection.selectedMediaOption(in: group) == option
            }

            // Alternate groups can omit fallback tracks. Select by track ID on the ready item.
            let target = audio[index]
            guard try await target.load(.isPlayable) else { return false }
            let voices = item.tracks.filter { $0.assetTrack?.mediaType == .audio }
            guard let chosen = voices.first(where: { $0.assetTrack?.trackID == target.trackID }) else { return false }
            for track in voices { track.isEnabled = track === chosen }
            return voices.allSatisfy { $0.isEnabled == ($0 === chosen) }
        } catch {
            return false
        }
    }
}
