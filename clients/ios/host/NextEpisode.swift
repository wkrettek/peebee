import SwiftUI
import AVKit

extension SystemPlayer {
    @MainActor func upNext(_ data: [String: Any]) {
        guard let seconds = data["seconds"] as? Int, seconds > 0, let view = controller?.view else {
            nextCard?.removeFromSuperview()
            nextCard = nil
            subtitle.nextCard = nil
            return
        }
        let config = UIHostingConfiguration {
            NextEpisode(seconds: seconds, style: data["style"] as? String ?? "",
                        title: data["title"] as? String ?? "", place: data["place"] as? String ?? "",
                        details: data["details"] as? String ?? "")
        }.margins(.all, 0)
        if let nextCard {
            nextCard.configuration = config
            return
        }
        let card = config.makeContentView()
        card.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(card)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            card.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -12),
            card.leadingAnchor.constraint(greaterThanOrEqualTo: safe.leadingAnchor, constant: 12),
            card.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -104),
        ])
        nextCard = card
        subtitle.nextCard = card
        if !UIAccessibility.isReduceMotionEnabled {
            card.alpha = 0
            UIView.animate(withDuration: 0.2, delay: 0, options: .allowUserInteraction) { card.alpha = 1 }
        }
    }
}

private struct NextEpisode: View {
    let seconds: Int
    let style, title, place, details: String
    private let gold = Color(red: 0.91, green: 0.65, blue: 0.31)

    var body: some View {
        HStack(spacing: 12) {
            if style == "compact" {
                Text("\(seconds)s").monospacedDigit().frame(width: 46, height: 46)
                    .overlay(Circle().trim(to: Double(seconds) / 20).stroke(gold, lineWidth: 3).rotationEffect(.degrees(-90)))
            }
            VStack(alignment: .leading, spacing: 5) {
                if style != "minimal" {
                    Text(style == "compact" ? ["Up next", place].filter { !$0.isEmpty }.joined(separator: " · ") : "Up next in \(seconds)s")
                        .foregroundStyle(gold).monospacedDigit()
                    Text(title).font(.headline)
                    if style != "compact" && !details.isEmpty { Text(details).foregroundStyle(.secondary) }
                }
                HStack {
                    Button(style == "minimal" ? "Next episode in \(seconds)s" : "Play now") {
                        Host.shared.hear(["NextAction": ["play": true]])
                    }.tint(gold).foregroundStyle(.black)
                    Button("Hide") { Host.shared.hear(["NextAction": ["play": false]]) }
                        .tint(Color(red: 0.11, green: 0.18, blue: 0.18))
                }.buttonStyle(.borderedProminent)
            }
        }
        .font(.subheadline.weight(.semibold)).foregroundStyle(.white).lineLimit(1)
        .padding(style == "minimal" ? 8 : 14)
        .frame(maxWidth: style == "minimal" ? 260 : 310, alignment: .leading)
        .background(.black.opacity(0.76), in: RoundedRectangle(cornerRadius: 16))
        .contentShape(Rectangle())
    }
}
