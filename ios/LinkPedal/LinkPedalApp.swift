import SwiftUI
import WebKit

@main
struct LinkPedalApp: App {
    var body: some Scene {
        WindowGroup { Home() }
    }
}

struct Home: View {
    @AppStorage(Server.key) private var address = Server.standard
    @State private var failed = false
    @State private var ready = false
    @State private var drawn = false // starting the web view holds up the screen, so the bike is drawn first
    @State private var typed = ""
    @State private var attempt = 0

    var body: some View {
        ZStack {
            Color.white.ignoresSafeArea()
            if let url = Server.url(from: address), !failed {
                if drawn { Page(url: url, failed: $failed, ready: $ready).id("\(address) \(attempt)").ignoresSafeArea() }
                if !ready { Loading().transition(.opacity).task { try? await Task.sleep(for: .milliseconds(60)); drawn = true } }
            } else {
                findServer
            }
        }
        .animation(.easeOut(duration: 0.3), value: ready)
        .preferredColorScheme(.light)
    }

    private var findServer: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("GLYDE Link isn’t answering").font(.custom("AvenirNext-Bold", size: 28))
            Text("Start it on your Mac with npm run phone, then type the address it shows.").font(.custom("AvenirNext-Medium", size: 17))
            TextField("your-mac.local:3000", text: $typed)
                .font(.custom("AvenirNext-DemiBold", size: 19))
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                .submitLabel(.go).onSubmit(connect)
                .padding(16).background(Color(red: 0.945, green: 0.949, blue: 0.957), in: RoundedRectangle(cornerRadius: 14))
            Button(action: connect) {
                Text("Connect").font(.custom("AvenirNext-Bold", size: 19)).frame(maxWidth: .infinity, minHeight: 56)
            }
            .foregroundStyle(.white).background(Color(red: 0.824, green: 0.247, blue: 0.102), in: RoundedRectangle(cornerRadius: 14))
            .disabled(Server.url(from: typed) == nil)
        }
        .padding(20)
        .onAppear { typed = address.replacingOccurrences(of: "http://", with: "") }
    }

    private func connect() {
        guard Server.url(from: typed) != nil else { return }
        address = typed
        failed = false
        ready = false
        attempt += 1
    }
}

struct Page: UIViewRepresentable {
    let url: URL
    @Binding var failed: Bool
    @Binding var ready: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let bridge = context.coordinator.bridge, setup = WKWebViewConfiguration()
        setup.userContentController.add(bridge, name: LocationBridge.name)
        setup.userContentController.addUserScript(WKUserScript(source: LocationBridge.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: setup)
        bridge.web = web
        web.navigationDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = .white
        web.scrollView.contentInsetAdjustmentBehavior = .never // the page leaves room for the notch itself
        web.allowsBackForwardNavigationGestures = true
        #if DEBUG
        web.isInspectable = true
        #endif
        web.load(URLRequest(url: url, timeoutInterval: 10))
        return web
    }
    func updateUIView(_ web: WKWebView, context: Context) {}
    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.bridge.reset()
        web.configuration.userContentController.removeScriptMessageHandler(forName: LocationBridge.name)
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        let page: Page
        let bridge: LocationBridge
        init(_ page: Page) {
            self.page = page
            bridge = LocationBridge { [url = page.url] in Server.isSame($0, url) }
        }

        func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard let to = action.request.url, !Server.isSame(to, page.url), to.absoluteString != "about:blank" else { return decisionHandler(.allow) }
            if action.navigationType == .linkActivated, ["http", "https"].contains(to.scheme) { UIApplication.shared.open(to) }
            decisionHandler(.cancel)
        }
        func webView(_ web: WKWebView, didCommit navigation: WKNavigation!) { bridge.reset() }
        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
            // Loaded isn't the same as on screen. The second frame is.
            web.callAsyncJavaScript("await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))", in: nil, in: .page) { [page] _ in page.ready = true }
        }
        func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as? URLError)?.code != .cancelled { page.failed = true }
        }
        func webViewWebContentProcessDidTerminate(_ web: WKWebView) { web.reload() }
    }
}
