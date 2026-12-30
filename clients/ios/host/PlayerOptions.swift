import UIKit

@MainActor final class PlayerOptions {
    private let subtitles: UIButton
    private let audio: UIButton
    private let settings: UIButton
    private let native: NativeSubtitles
    private var names: [String] = []
    private var selected = -1
    private var nativeRequested = false
    var layout: (() -> Void)?

    init(subtitles: UIButton, audio: UIButton, settings: UIButton, native: NativeSubtitles) {
        self.subtitles = subtitles
        self.audio = audio
        self.settings = settings
        self.native = native
        for button in [subtitles, audio, settings] {
            button.showsMenuAsPrimaryAction = true
            button.preferredMenuElementOrder = .fixed
            button.isHidden = true
        }
        native.changed = { [weak self] in self?.subtitleMenu() }
    }

    func tracks(_ data: [String: Any]) {
        names = data["names"] as? [String] ?? []
        selected = data["selected"] as? Int ?? -1
        nativeRequested = data["native"] as? Bool ?? false
        subtitleMenu()
    }

    private func subtitleMenu() {
        let current = names.indices.contains(selected) ? selected : -1
        var actions = (["Off"] + names).enumerated().map { row, title in
            let index = row - 1
            return action(title, checked: !nativeRequested && index == current, event: ["SelectSubtitle": ["index": index]])
        } + native.actions(selected: nativeRequested)
        if nativeRequested && !actions.contains(where: { $0.state == .on }) {
            actions.append(UIAction(title: "iOS · Loading…", attributes: .disabled, state: .on) { _ in })
        }
        subtitles.menu = UIMenu(title: "Subtitles", children: actions)
        subtitles.accessibilityValue = value(actions)
        subtitles.isHidden = actions.count == 1
        layout?()
    }

    func controls(_ data: [String: Any]) {
        native.commit(data["native"] as? Bool ?? false, pending: !(data["pending"] as? String ?? "").isEmpty)

        let tracks = choices(data["audio"], selected: data["sound"], event: "SelectAudio", symbol: "waveform")
        audio.menu = UIMenu(title: "Audio", children: tracks)
        audio.accessibilityValue = value(tracks)
        audio.isHidden = tracks.count < 2

        let qualities = choices(data["qualities"], selected: data["quality"], event: "SelectQuality", symbol: "tv")
        let speeds = (data["speeds"] as? [Double] ?? []).map { rate in
            action(rate == 1 ? "1× Normal" : "\(rate.formatted())×", checked: rate == data["speed"] as? Double,
                   event: ["Remote": ["press": ["Speed": ["to": rate]]]])
        }
        var menus: [UIMenu] = []
        if qualities.count > 1 { menus.append(group("Quality", "tv", qualities)) }
        menus.append(group("Speed", "speedometer", speeds))
        if data["resize"] as? Bool == true {
            let sizes = (data["sizes"] as? [Int] ?? []).map { size in
                action("\(size)%", checked: size == data["size"] as? Int, event: ["CaptionSize": ["size": size]])
            }
            menus.append(group("Caption Size", "textformat.size", sizes))
        }
        settings.menu = UIMenu(title: "Settings", children: menus)
        settings.accessibilityValue = menus.compactMap { menu in
            menu.subtitle.map { "\(menu.title) \($0)" }
        }.joined(separator: ", ")
        settings.isHidden = false
    }

    private func group(_ title: String, _ symbol: String, _ actions: [UIAction]) -> UIMenu {
        let menu = UIMenu(title: title, image: UIImage(systemName: symbol), children: actions)
        menu.subtitle = actions.first { $0.state == .on }?.title
        return menu
    }

    private func choices(_ list: Any?, selected: Any?, event: String, symbol: String) -> [UIAction] {
        (list as? [[String: Any]] ?? []).compactMap { choice in
            guard let index = choice["index"] as? Int, let name = choice["name"] as? String else { return nil }
            return action(name, checked: index == selected as? Int, event: [event: ["index": index]], symbol: symbol)
        }
    }

    private func value(_ actions: [UIAction]) -> String? {
        guard let choice = actions.first(where: { $0.state == .on }) else { return nil }
        return [choice.title, choice.subtitle].compactMap { $0 }.joined(separator: ", ")
    }

    private func action(_ title: String, checked: Bool, event: Any, symbol: String? = nil) -> UIAction {
        let parts = title.components(separatedBy: " - ")
        let row = UIAction(title: parts[0], image: symbol.flatMap { UIImage(systemName: $0) }, state: checked ? .on : .off) { _ in
            Host.shared.hear(event)
        }
        if parts.count > 1 {
            let formats = ["SUBRIP": "SRT", "MOV_TEXT": "MP4 text", "PGSSUB": "PGS", "DVDSUB": "DVD", "WEBVTT": "WebVTT"]
            row.subtitle = parts.dropFirst().map { formats[$0] ?? $0 }.joined(separator: " · ")
        }
        return row
    }
}
