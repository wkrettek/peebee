import UIKit

extension UITouch {
    // NOTE: UIScreenEdgePanGestureRecognizer can miss touches 4 pt from the edge on small screens.
    var startsAtLeftEdge: Bool { type == .direct && location(in: window).x <= 24 }
}

final class BackGesture: NSObject, UIGestureRecognizerDelegate {
    private weak var page: UIViewController?
    private weak var surface: UIView?
    private let back: (Bool) -> Bool
    private let overlay = UIView()
    private let arrow = UIImageView(image: UIImage(systemName: "chevron.left",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .bold)))
    private var width: CGFloat = 0
    private var transition: UIViewPropertyAnimator?
    private let pan = UIPanGestureRecognizer()
    var onCard = false {
        didSet { if onCard != oldValue { pan.delaysTouchesBegan = !onCard } }
    }

    init(page: UIViewController, surface: UIView, back: @escaping (Bool) -> Bool) {
        self.page = page
        self.surface = surface
        self.back = back
        super.init()
        arrow.bounds.size = CGSize(width: 40, height: 40)
        arrow.contentMode = .center
        arrow.layer.cornerRadius = 20
        arrow.backgroundColor = UIColor(red: 0.18, green: 0.48, blue: 0.47, alpha: 1)
        arrow.tintColor = .white
        overlay.addSubview(arrow)
        pan.addTarget(self, action: #selector(drag))
        pan.maximumNumberOfTouches = 1
        // Cards stop a glide on contact. Elsewhere a Down can blur a field or move a row.
        pan.delaysTouchesBegan = true
        pan.delegate = self
        page.view.addGestureRecognizer(pan)
    }

    func slide(opening: Bool) {
        guard let surface, let view = surface.superview else { return }
        transition?.stopAnimation(false)
        transition?.finishAnimation(at: .end)
        guard let previous = surface.snapshotView(afterScreenUpdates: false) else { return }
        previous.frame = surface.frame
        previous.isUserInteractionEnabled = false
        previous.accessibilityElementsHidden = true
        let card = opening ? surface : previous
        let underneath = opening ? previous : surface
        card.layer.cornerRadius = 24
        card.clipsToBounds = true
        let outside = CGAffineTransform(translationX: view.bounds.width, y: 0)
        let behind = CGAffineTransform(translationX: -view.bounds.width * 0.28, y: 0)
        if opening {
            view.insertSubview(previous, belowSubview: surface)
            card.transform = outside
        } else {
            view.insertSubview(previous, aboveSubview: surface)
            underneath.transform = behind
            underneath.alpha = 0.65
        }
        let animator = UIViewPropertyAnimator(duration: opening ? 0.30 : 0.20,
            controlPoint1: CGPoint(x: 0.18, y: 0.85), controlPoint2: CGPoint(x: 0.32, y: 1))
        animator.isUserInteractionEnabled = opening
        animator.addAnimations {
            card.transform = opening ? .identity : outside
            underneath.transform = opening ? behind : .identity
            underneath.alpha = opening ? 0.65 : 1
        }
        animator.addCompletion { [weak self] _ in
            previous.removeFromSuperview()
            card.layer.cornerRadius = 0
            card.clipsToBounds = false
            self?.transition = nil
        }
        transition = animator
        animator.startAnimation()
    }

    private var canBegin: Bool {
        transition == nil && overlay.superview == nil && page?.presentedViewController == nil
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        touch.view === surface && (touch.startsAtLeftEdge || onCard && touch.type == .direct) && canBegin &&
            surface?.perform(Selector(("finger"))) == nil && back(false)
    }

    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard let pan = gesture as? UIPanGestureRecognizer else { return false }
        let velocity = pan.velocity(in: pan.view)
        return velocity.x > abs(velocity.y) && canBegin
    }

    @objc private func drag(_ pan: UIPanGestureRecognizer) {
        guard let view = pan.view, let surface else { return }
        let film = view.subviews.first { $0 is Film }
        let distance = max(0, pan.translation(in: view).x)
        let target = min(view.bounds.width * 0.36, 220)
        let reduced = UIAccessibility.isReduceMotionEnabled
        switch pan.state {
        case .began, .changed:
            if pan.state == .began {
                surface.perform(Selector(("stopGlide")))
                width = view.bounds.width
                overlay.frame = view.bounds
                view.insertSubview(overlay, aboveSubview: surface)
                arrow.center.y = pan.location(in: view).y
            }
            let progress = min(1, distance / target)
            let shift = reduced ? 0 : 64 * progress + min(18, max(0, distance - target) * 0.12)
            surface.transform = CGAffineTransform(translationX: shift, y: 0)
            film?.transform = surface.transform
            arrow.center.x = view.safeAreaInsets.left + (reduced ? 32 : shift - 32)
            arrow.alpha = 0.3 + 0.7 * progress
        case .ended, .cancelled, .failed:
            let speed = pan.velocity(in: view).x
            let finish = distance >= 32 && speed > -250 && distance + speed * 0.15 >= target
            if pan.state == .ended && finish && width == view.bounds.width && page?.presentedViewController == nil && back(true) {
                surface.perform(Selector(("tick:")), with: nil)
                if transition != nil {
                    film?.transform = .identity
                    overlay.removeFromSuperview()
                    return
                }
            }
            UIView.animate(withDuration: reduced ? 0.1 : 0.2, delay: 0, options: .curveEaseOut) {
                surface.transform = .identity
                film?.transform = .identity
                self.arrow.alpha = 0
            } completion: { _ in self.overlay.removeFromSuperview() }
        default: break
        }
    }
}
