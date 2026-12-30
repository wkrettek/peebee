import AVFoundation
import MediaPlayer

@MainActor final class NowPlaying {
    private var session: MPNowPlayingSession?
    private var name = ""

    func title(_ text: String) {
        name = text
        session?.players.first?.currentItem?.nowPlayingInfo = text.isEmpty ? nil : [MPMediaItemPropertyTitle: text]
    }

    func clear() {
        title("")
        session = nil
    }

    func follow(_ player: AVPlayer) {
        if session?.players.first === player { return title(name) }
        let session = MPNowPlayingSession(players: [player])
        self.session = session
        title(name)
        session.automaticallyPublishesNowPlayingInfo = true
        session.becomeActiveIfPossible(completion: nil)

        let controls = session.remoteCommandCenter
        let send: @MainActor @Sendable (any Sendable) -> Void = { [weak self, weak session] value in
            guard let session, self?.session === session else { return }
            Host.shared.hear(["Remote": ["press": value]])
        }
        func bind(_ command: MPRemoteCommand, _ press: @escaping @Sendable (MPRemoteCommandEvent) -> (any Sendable)?) {
            command.addTarget { @Sendable event in
                guard let value = press(event) else { return .commandFailed }
                DispatchQueue.main.async { send(value) }
                return .success
            }
        }

        bind(controls.playCommand) { _ in "Play" }
        bind(controls.pauseCommand) { _ in "Pause" }
        bind(controls.togglePlayPauseCommand) { _ in "Toggle" }
        bind(controls.stopCommand) { _ in "Stop" }
        bind(controls.changePlaybackPositionCommand) { event in
            guard let time = (event as? MPChangePlaybackPositionCommandEvent)?.positionTime, time.isFinite else { return nil }
            return ["Seek": ["to": time]]
        }
        for (command, sign) in [(controls.skipBackwardCommand, -1.0), (controls.skipForwardCommand, 1.0)] {
            command.preferredIntervals = [10]
            bind(command) { event in
                guard let seconds = (event as? MPSkipIntervalCommandEvent)?.interval, seconds.isFinite else { return nil }
                return ["Skip": ["by": sign * seconds]]
            }
        }
    }
}
