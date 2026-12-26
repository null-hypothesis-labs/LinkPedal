import SwiftUI

/// The home page's bike, already riding while the page opens. It has the same drawing, size and place as in the page
/// (see web/public/index.html and scene.js), so the page fades in around it.
struct Loading: View {
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var start = Date.now

    private static let speed = 72.0, wheel = 21.0 // points a second, and the size of a wheel on the ground
    private static let boxes = 281.0, title = 92.0 // the page's search boxes and its name, which leave the drawing the space between

    /// The page's drawing is 390 by 204 with the road 14 above its edge. It fills its space, at most 330 high.
    private static func place(_ size: CGSize, _ insets: EdgeInsets) -> (scale: Double, middle: Double, road: Double) {
        let whole = size.height + insets.top + insets.bottom, below = boxes + insets.bottom
        let scale = max(size.width / 390, min(330, max(110, whole - below - title - insets.top)) / 204)
        return (scale, size.width / 2 + 5 * scale, whole - below - 14 * scale)
    }

    var body: some View {
        GeometryReader { screen in
            let (scale, middle, roadside) = Self.place(screen.size, screen.safeAreaInsets)
            TimelineView(.animation(paused: still)) { time in
                Canvas { canvas, _ in
                    let far = still ? 0 : time.date.timeIntervalSince(start) * Self.speed
                    let x = 200.0
                    canvas.translateBy(x: middle - x * scale, y: roadside)
                    canvas.scaleBy(x: scale, y: scale)

                    var road = Path()
                    road.move(to: CGPoint(x: -4, y: Self.ground(far - 4)))
                    for at in stride(from: 0.0, through: 396, by: 4) { road.addLine(to: CGPoint(x: at, y: Self.ground(far + at))) }
                    canvas.stroke(road, with: .color(Self.ink), style: Self.line(2.6))

                    let back = Self.ground(far + x - 42), front = Self.ground(far + x + 42)
                    canvas.translateBy(x: x, y: (back + front) / 2)
                    canvas.rotate(by: .radians(atan2(front - back, 84)))
                    canvas.scaleBy(x: 0.8, y: 0.8)
                    canvas.stroke(Self.frame, with: .color(.white), style: Self.line(13))
                    canvas.stroke(Self.frame, with: .color(Self.orange), style: Self.line(5.4))
                    for hub in [-52.5, 52.5] {
                        var turning = canvas
                        turning.translateBy(x: hub, y: -26)
                        turning.rotate(by: .radians(far / Self.wheel))
                        turning.stroke(Self.spokes, with: .color(Self.orange), style: Self.line(2))
                    }
                }
            }
            .background(.white)
            .ignoresSafeArea()
        }
        .accessibilityElement()
        .accessibilityLabel("Opening GLYDE Link")
    }

    private static let ink = Color(red: 0.043, green: 0.043, blue: 0.047), orange = Color(red: 0.839, green: 0.255, blue: 0.102)
    private static func line(_ width: Double) -> StrokeStyle { StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round) }

    /// Low, rolling hills that start out flat, as the page does.
    private static func ground(_ x: Double) -> Double {
        let hills = min(1, max(0, (x - 300) / 300))
        return -hills * 9 * (1 - cos((x - 300) / 70))
    }

    private static let frame = Path { p in
        func draw(_ points: [(Double, Double)]) {
            p.move(to: CGPoint(x: points[0].0, y: points[0].1))
            for point in points.dropFirst() { p.addLine(to: CGPoint(x: point.0, y: point.1)) }
        }
        draw([(-52.5, -26), (-12.5, -22), (-25.5, -58), (33.5, -58), (-12.5, -22)])
        draw([(-25.5, -58), (-52.5, -26)])
        draw([(52.5, -26), (30.5, -68)])
        p.addCurve(to: CGPoint(x: 46.5, y: -70), control1: CGPoint(x: 28.5, y: -76), control2: CGPoint(x: 42.5, y: -78))
        draw([(-33.5, -54), (-15.5, -54)])
        draw([(-24.5, -69), (-24.5, -58)])
        for hub in [-52.5, 52.5] { p.addEllipse(in: CGRect(x: hub - 26, y: -52, width: 52, height: 52)) }
    }
    private static let spokes = Path { p in
        p.move(to: CGPoint(x: 0, y: -24)); p.addLine(to: CGPoint(x: 0, y: 24))
        p.move(to: CGPoint(x: -24, y: 0)); p.addLine(to: CGPoint(x: 24, y: 0))
    }
}
