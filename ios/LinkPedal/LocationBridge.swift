import CoreLocation
import WebKit
#if os(iOS)
import UIKit
#endif

/// Gives the web page the phone's location. Safari only does that on a secure address,
/// and a Mac on the same Wi-Fi isn't one. The page keeps using `navigator.geolocation` as it is.
final class LocationBridge: NSObject, WKScriptMessageHandler, CLLocationManagerDelegate {
    static let name = "location"
    weak var web: WKWebView?
    private let manager = CLLocationManager()
    private var wanted = false
    private var allowedPage: (URL) -> Bool

    init(allowedPage: @escaping (URL) -> Bool) {
        self.allowedPage = allowedPage
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    static let script = """
    (() => {
      const post = (on) => webkit.messageHandlers.location.postMessage(on);
      const waiting = new Map(); // id: { ok, bad, once, timer }
      let last = 0;
      const drop = (id) => { clearTimeout(waiting.get(id)?.timer); if (waiting.delete(id) && !waiting.size) post(false); };
      const add = (ok, bad, options, once) => {
        const id = ++last, entry = { ok, bad, once };
        if (once && options?.timeout) entry.timer = setTimeout(() => { drop(id); bad?.({ code: 3, message: 'Timed out' }); }, options.timeout);
        waiting.set(id, entry);
        post(true);
        return id;
      };
      const each = (what) => { for (const [id, w] of [...waiting]) { if (w.once) drop(id); what(w); } };
      window.linkPedalLocation = {
        found: (latitude, longitude, accuracy, heading, speed, timestamp) => each((w) => w.ok({ coords: { latitude, longitude, accuracy, heading, speed }, timestamp })),
        failed: (code) => each((w) => w.bad?.({ code, message: 'No location' })),
      };
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
        getCurrentPosition: (ok, bad, options) => { add(ok, bad, options, true); },
        watchPosition: (ok, bad, options) => add(ok, bad, options, false),
        clearWatch: drop,
      } });
    })();
    """

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // Only GLYDE Link's own page may ask, never a frame or another site.
        guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url, allowedPage(url) else { return }
        wanted = message.body as? Bool ?? false
        keepScreenOn(wanted)
        wanted ? begin() : manager.stopUpdatingLocation()
    }

    /// A new page has asked for nothing yet.
    func reset() {
        wanted = false
        keepScreenOn(false)
        manager.stopUpdatingLocation()
    }

    private func begin() {
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .denied, .restricted: run("linkPedalLocation.failed(1)")
        default:
            manager.startUpdatingLocation()
            if let spot = manager.location, spot.timestamp.timeIntervalSinceNow > -15 { send(spot) }
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if wanted, manager.authorizationStatus != .notDetermined { begin() }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        if let spot = locations.last { send(spot) }
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // "Unknown" means it's still looking.
        if (error as? CLError)?.code != .locationUnknown { run("linkPedalLocation.failed(2)") }
    }

    private func send(_ spot: CLLocation) {
        let heading = spot.course >= 0 ? "\(spot.course)" : "null", speed = spot.speed >= 0 ? "\(spot.speed)" : "null"
        run("linkPedalLocation.found(\(spot.coordinate.latitude),\(spot.coordinate.longitude),\(spot.horizontalAccuracy),\(heading),\(speed),\(spot.timestamp.timeIntervalSince1970 * 1000))")
    }
    private func run(_ script: String) { web?.evaluateJavaScript(script) }

    private func keepScreenOn(_ on: Bool) {
        #if os(iOS)
        UIApplication.shared.isIdleTimerDisabled = on
        #endif
    }
}
