import SwiftUI
import WebKit
import Security

@main struct UnchainedApp: App {
    var body: some Scene { WindowGroup { WebView().ignoresSafeArea().onOpenURL { Shell.shared.open($0) } } }
}

struct WebView: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { Shell.shared.web }
    func updateUIView(_ v: WKWebView, context: Context) {}
}

final class Shell: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply, WKUIDelegate, WKNavigationDelegate {
    static let shared = Shell()
    private let prefs = UserDefaults.standard
    private let store = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("www")
    private var pending: String?, booted = false

    lazy var web: WKWebView = {
        // Go back to the built-in screens after a new install, or if downloaded ones never started.
        let build = "\(Bundle.main.infoDictionary?["CFBundleShortVersionString"] ?? "")-\(Bundle.main.infoDictionary?["CFBundleVersion"] ?? "")"
        if prefs.string(forKey: "build") != build || prefs.bool(forKey: "starting") { try? FileManager.default.removeItem(at: store); prefs.removeObject(forKey: "bundle"); prefs.set(build, forKey: "build") }
        prefs.set(true, forKey: "starting")
        let c = WKWebViewConfiguration()
        c.setURLSchemeHandler(self, forURLScheme: "unchained")
        c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
        c.allowsInlineMediaPlayback = true
        let w = WKWebView(frame: .zero, configuration: c)
        w.uiDelegate = self; w.navigationDelegate = self; w.isOpaque = false; w.backgroundColor = .systemBackground
        w.scrollView.contentInsetAdjustmentBehavior = .never; w.scrollView.bounces = false
        w.load(URLRequest(url: URL(string: "unchained://app/index.html")!))
        return w
    }()

    func open(_ url: URL) {
        guard url.host == "pair", let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value,
              code.range(of: "^[A-Za-z0-9_-]{20,600}$", options: .regularExpression) != nil else { return }
        pending = code; deliver()
    }
    private func deliver() { guard booted, let c = pending else { return }; pending = nil; web.evaluateJavaScript("window.unchainedPair('\(c)')", completionHandler: nil) }

    // Serves the app's own screens
    func webView(_ w: WKWebView, start task: WKURLSchemeTask) {
        let name = task.request.url!.lastPathComponent
        let local = store.appendingPathComponent(name), built = Bundle.main.resourceURL!.appendingPathComponent("phone/" + name)
        guard task.request.url?.host == "app", let d = (try? Data(contentsOf: local)) ?? (try? Data(contentsOf: built)) else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
        let type = ["html": "text/html", "js": "text/javascript", "css": "text/css", "png": "image/png", "webmanifest": "application/manifest+json"][(name as NSString).pathExtension] ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type + (type.hasPrefix("text") ? "; charset=utf-8" : ""), "Cache-Control": "no-store"])!)
        task.didReceive(d); task.didFinish()
    }
    func webView(_ w: WKWebView, stop task: WKURLSchemeTask) {}

    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler reply: @escaping (Any?, String?) -> Void) {
        // Previewed pages run in frames and must not reach secrets.
        guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == "unchained", let b = m.body as? [String: Any], let op = b["op"] as? String else { return reply(nil, "Not allowed") }
        switch op {
        case "getSecret": reply(secret(b["key"] as? String ?? ""), nil)
        case "setSecret": setSecret(b["key"] as? String ?? "", b["value"] as? String ?? ""); reply(true, nil)
        case "copy": UIPasteboard.general.string = b["text"] as? String; reply(true, nil)
        case "haptic": UIImpactFeedbackGenerator(style: .light).impactOccurred(); reply(true, nil)
        case "booted": booted = true; prefs.set(false, forKey: "starting"); reply(true, nil); deliver()
        case "bundleVersion": reply(prefs.string(forKey: "bundle") ?? "", nil)
        case "saveBundle":
            guard let v = b["version"] as? String, let files = b["files"] as? [String: String], files["index.html"] != nil else { return reply(nil, "Bad update") }
            do {
                let tmp = store.appendingPathExtension("new"); try? FileManager.default.removeItem(at: tmp)
                try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
                for (n, d) in files where n.range(of: "^[A-Za-z0-9.-]+$", options: .regularExpression) != nil && !n.hasPrefix(".") { try Data(base64Encoded: d)?.write(to: tmp.appendingPathComponent(n)) }
                try? FileManager.default.removeItem(at: store); try FileManager.default.moveItem(at: tmp, to: store)
                prefs.set(v, forKey: "bundle"); reply(true, nil)
            } catch { reply(nil, error.localizedDescription) }
        default: reply(nil, "Unknown")
        }
    }

    private func query(_ k: String) -> [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "unchained", kSecAttrAccount as String: k] }
    private func secret(_ k: String) -> String {
        var q = query(k), out: AnyObject?; q[kSecReturnData as String] = true
        return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? String(data: out as? Data ?? Data(), encoding: .utf8) ?? "" : ""
    }
    private func setSecret(_ k: String, _ v: String) {
        SecItemDelete(query(k) as CFDictionary); guard !v.isEmpty else { return }
        var q = query(k); q[kSecValueData as String] = Data(v.utf8); q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly; SecItemAdd(q as CFDictionary, nil)
    }

    // Links open in Safari; the app itself never navigates away
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { if let u = a.request.url, ["http", "https"].contains(u.scheme) { UIApplication.shared.open(u) }; return nil }
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) { decisionHandler(a.targetFrame?.isMainFrame == true && a.request.url?.scheme != "unchained" ? .cancel : .allow) }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }
}
