import AVFoundation
import UIKit

/// AVFoundation may offer additional captions for the current audio language.
/// Only a menu tap can select one, even if the system has a preferred language.
@MainActor final class NativeSubtitles: NSObject, @preconcurrency AVPlayerItemLegibleOutputPushDelegate {
    private weak var item: AVPlayerItem?
    private var group: AVMediaSelectionGroup?
    private var loaded = false
    private var observation: NSObjectProtocol?
    private var status: NSKeyValueObservation?
    private var wanted: Any?
    private var active: AVMediaSelectionOption?
    private var committed = false
    private let overlay: SubtitleOverlay
    var changed: (() -> Void)?

    init(_ overlay: SubtitleOverlay) { self.overlay = overlay }

    func follow(_ item: AVPlayerItem?) {
        guard self.item !== item else { return }
        if let observation { NotificationCenter.default.removeObserver(observation) }
        status = nil
        self.item = item
        loaded = false
        group = nil
        active = nil
        overlay.native(nil)
        changed?()
        guard let item else { return }
        let output = item.outputs.first { $0 is AVPlayerItemLegibleOutput } as? AVPlayerItemLegibleOutput
        output?.setDelegate(self, queue: .main)
        status = item.observe(\.status) { [weak self] item, _ in
            DispatchQueue.main.async { if self?.item === item { self?.apply() } }
        }
        Task { [weak self] in
            let group = try? await item.asset.loadMediaSelectionGroup(for: .legible)
            guard let self, self.item === item else { return }
            self.loaded = true
            self.group = group
            self.observation = NotificationCenter.default.addObserver(forName: AVPlayerItem.mediaSelectionDidChangeNotification,
                                                                      object: item, queue: .main) { [weak self] _ in
                Task { @MainActor in if self?.item === item { self?.apply() } }
            }
            self.apply()
        }
    }

    private var options: [AVMediaSelectionOption] {
        #if compiler(>=6.2)
        if #available(iOS 26, *), let item, let group {
            // The server owns embedded tracks. iOS supplies transcriptions for the active audio.
            var choices = group.options.filter(\.isPlayable)
            #if compiler(>=6.4)
            if #available(iOS 27, *) { choices = item.selectableMediaSelectionOptions(in: group) }
            #endif
            return choices.filter {
                $0.hasMediaCharacteristic(.machineGenerated) && !$0.hasMediaCharacteristic(.containsOnlyForcedSubtitles)
            }
        }
        #endif
        return []
    }

    func commit(_ enabled: Bool, pending: Bool) {
        if !enabled && !pending { wanted = nil }
        guard committed != enabled else { return }
        committed = enabled
        apply()
    }

    private func apply() {
        guard let item, loaded else { return }
        let option = committed ? wanted.flatMap { group?.mediaSelectionOption(withPropertyList: $0) } : nil
        let choice = option.flatMap { options.contains($0) ? $0 : nil }
        if let group, item.currentMediaSelection.selectedMediaOption(in: group) != choice {
            item.select(choice, in: group)
        }
        if choice != active {
            active = choice
            overlay.native(choice == nil ? nil : "")
        }
        if committed && choice == nil && item.status == .readyToPlay {
            committed = false
            wanted = nil
            Host.shared.hear("NativeSubtitleEnded")
        }
        changed?()
    }

    func actions(selected: Bool) -> [UIAction] {
        let checked = selected ? wanted.flatMap { group?.mediaSelectionOption(withPropertyList: $0) } : nil
        return options.map { option in
            UIAction(title: "iOS · \(option.displayName)", state: option == checked ? .on : .off) { [weak self, weak item] _ in
                guard let self, let item, self.item === item, self.options.contains(option) else { return }
                self.wanted = option.propertyList()
                if self.committed { self.apply() }
                Host.shared.hear("NativeSubtitle")
            }
        }
    }

    func legibleOutput(_ output: AVPlayerItemLegibleOutput, didOutputAttributedStrings strings: [NSAttributedString],
                       nativeSampleBuffers: [Any], forItemTime time: CMTime) {
        guard active != nil, item?.outputs.contains(output) == true else { return }
        overlay.native(subtitleText(strings.map(\.string)))
    }

    func outputSequenceWasFlushed(_ output: AVPlayerItemOutput) {
        guard active != nil, item?.outputs.contains(output) == true else { return }
        overlay.native("")
    }
}
