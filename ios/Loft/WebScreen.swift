import SwiftUI
import WebKit

/// The Loft web app in a WKWebView, plus an overlay when the server can't be reached.
struct WebScreen: View {
    let server: URL
    var onChangeServer: () -> Void
    @StateObject private var model = WebModel()

    var body: some View {
        ZStack {
            WebView(server: server, model: model, onChangeServer: onChangeServer)
            if let failure = model.failure {
                VStack(spacing: 14) {
                    Text("Can't reach Loft").font(.title3.weight(.semibold)).foregroundColor(.white)
                    Text(failure).font(.footnote).foregroundColor(.white.opacity(0.6)).multilineTextAlignment(.center)
                    Button("Try again") { model.reload() }
                        .padding(.horizontal, 22).padding(.vertical, 11)
                        .background(Color(red: 0.357, green: 0.357, blue: 0.839)).foregroundColor(.white).cornerRadius(11)
                    Button("Use a different address", action: onChangeServer).foregroundColor(.white.opacity(0.7))
                }
                .padding(30).frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(red: 0.094, green: 0.094, blue: 0.114))
            }
        }
    }
}

final class WebModel: ObservableObject {
    @Published var failure: String?
    weak var webView: WKWebView?
    private var observers: [NSObjectProtocol] = []
    deinit { observers.forEach { NotificationCenter.default.removeObserver($0) } }
    /// Listens for the device token and for taps on notifications, and passes both to the page.
    func startPush() {
        guard observers.isEmpty else { return }
        observers.append(NotificationCenter.default.addObserver(forName: .loftPushToken, object: nil, queue: .main) { [weak self] n in
            if let t = n.object as? String { self?.sendToken(t) }
        })
        observers.append(NotificationCenter.default.addObserver(forName: .loftOpenHash, object: nil, queue: .main) { [weak self] n in
            if let h = n.object as? String { self?.openHash(h) }
        })
    }
    func sendToken(_ token: String) {
        webView?.evaluateJavaScript("window.loftNativePush && window.loftNativePush(\"\(token)\", \"\(Push.environment)\")")
    }
    func openHash(_ hash: String) {
        let safe = hash.filter { $0.isNumber || $0 == "#" || $0 == "/" || $0 == "m" }
        webView?.evaluateJavaScript("(function(){ var h = \"\(safe)\"; if (location.hash === h) { location.hash = ''; } location.hash = h; })()")
    }
    func reload() { failure = nil; if let w = webView { if w.url == nil, let u = initial { w.load(URLRequest(url: u)) } else { w.reload() } } }
    var initial: URL?
}

/// A web view without iOS's own ▲ ▼ ✓ bar above the keyboard (it left a dark strip between the keyboard and the message box).
final class LoftWebView: WKWebView {
    override var inputAccessoryView: UIView? { nil }
}

struct WebView: UIViewRepresentable {
    let server: URL
    let model: WebModel
    let onChangeServer: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(server: server, model: model, onChangeServer: onChangeServer) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.applicationNameForUserAgent = "LoftiOS/1.3"
        config.userContentController.add(context.coordinator, name: "loft")
        let web = LoftWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = false   // the left edge opens the menu drawer instead
        web.scrollView.keyboardDismissMode = .interactive   // drag the page down to hide the keyboard
        web.scrollView.contentInsetAdjustmentBehavior = .never   // the page handles safe areas itself
        web.scrollView.bounces = false
        web.isOpaque = false
        let bg = UIColor(red: 0.094, green: 0.094, blue: 0.114, alpha: 1)
        web.backgroundColor = bg; web.scrollView.backgroundColor = bg
        if #available(iOS 15.0, *) { web.underPageBackgroundColor = bg }
        if #available(iOS 16.4, *) { web.isInspectable = true }
        model.webView = web; model.initial = server
        // Safety net: when the keyboard goes away, make sure the page is back at the top (no black strip left under the composer).
        NotificationCenter.default.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak web] _ in
            web?.scrollView.setContentOffset(.zero, animated: false)
        }
        model.startPush()
        web.load(URLRequest(url: server))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        let server: URL
        let model: WebModel
        let onChangeServer: () -> Void
        init(server: URL, model: WebModel, onChangeServer: @escaping () -> Void) { self.server = server; self.model = model; self.onChangeServer = onChangeServer }
        /// Talking into a note.
        private lazy var voice = Voice { [weak self] message, done in
            guard let web = self?.model.webView, let data = try? JSONSerialization.data(withJSONObject: message), let json = String(data: data, encoding: .utf8) else { return done(false) }
            web.evaluateJavaScript("window.loftNativeVoice ? (window.loftNativeVoice(\(json)), true) : false") { result, _ in done(result as? Bool == true) }
        }

        // The page can ask to switch workspace (the sign-in screen offers it inside the app).
        func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
            if let body = message.body as? String, body.hasPrefix("bg:"), let c = UIColor(loftHex: String(body.dropFirst(3))) {
                DispatchQueue.main.async {
                    message.webView?.backgroundColor = c; message.webView?.scrollView.backgroundColor = c
                    NotificationCenter.default.post(name: .loftPageColor, object: c)
                }
                return
            }
            if let body = message.body as? String, body.hasPrefix("voice-") { // only the page itself, never something shown inside it
                let from = message.frameInfo
                if from.isMainFrame, from.securityOrigin.host == server.host { DispatchQueue.main.async { self.voice.handle(body) } }
                return
            }
            switch message.body as? String {
            case "change-server": DispatchQueue.main.async { self.onChangeServer() }
            case "haptic-light": UIImpactFeedbackGenerator(style: .light).impactOccurred()
            case "haptic-medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            case "haptic-select": UISelectionFeedbackGenerator().selectionChanged()
            case "haptic-success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "enable-push":
                Push.enable()
                if let t = UserDefaults.standard.string(forKey: "loft.pushToken") { DispatchQueue.main.async { self.model.sendToken(t) } }
            default: break
            }
        }

        private func isOurs(_ url: URL?) -> Bool { url?.host == server.host && url?.port == server.port }

        func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.allow) }
            let scheme = url.scheme?.lowercased() ?? ""
            if scheme == "about" || scheme == "blob" || scheme == "data" || isOurs(url) { return decisionHandler(.allow) }
            if ["http", "https", "mailto", "tel"].contains(scheme) { UIApplication.shared.open(url) }
            decisionHandler(.cancel)
        }

        // Links that want a new window (target=_blank) open outside the app, unless they are our own pages.
        func webView(_ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url {
                if isOurs(url) { web.load(action.request) } else if ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") { UIApplication.shared.open(url) }
            }
            return nil
        }

        func webView(_ web: WKWebView, didCommit navigation: WKNavigation!) { DispatchQueue.main.async { self.voice.kill() } } // a new page knows nothing of the talk
        func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) { DispatchQueue.main.async { self.model.failure = nil } }
        func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error) }
        func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error) }
        private func fail(_ error: Error) {
            if (error as NSError).code == NSURLErrorCancelled { return }
            DispatchQueue.main.async { self.model.failure = error.localizedDescription }
        }

        // Calls use the microphone. iOS itself has already asked for it, so don't ask a second time. The camera is never used.
        @available(iOS 15.0, *)
        func webView(_ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(type == .microphone && frame.isMainFrame && origin.host == server.host ? .grant : .deny)
        }

        // Native versions of alert(), confirm() and prompt(), which the web app uses.
        private func top() -> UIViewController? {
            let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            var vc = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
            while let p = vc?.presentedViewController { vc = p }
            return vc
        }
        func webView(_ web: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            if let vc = top() { vc.present(a, animated: true) } else { completionHandler() }
        }
        func webView(_ web: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            if let vc = top() { vc.present(a, animated: true) } else { completionHandler(false) }
        }
        func webView(_ web: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
            let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            a.addTextField { $0.text = defaultText }
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
            if let vc = top() { vc.present(a, animated: true) } else { completionHandler(nil) }
        }
    }
}

extension Notification.Name { static let loftPageColor = Notification.Name("loft.pageColor") }

extension UIColor {
    /// "#rrggbb" → colour (the page tells the app its background colour so no dark gap shows around the keyboard).
    convenience init?(loftHex: String) {
        var h = loftHex.trimmingCharacters(in: .whitespaces)
        if h.hasPrefix("#") { h.removeFirst() }
        guard h.count == 6, let v = UInt32(h, radix: 16) else { return nil }
        self.init(red: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
    }
}
