import Cocoa
import WebKit

class Receiver: NSObject, WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        print(message.body)
        if String(describing: message.body).hasPrefix("Pass ") {
            fflush(stdout)
            return
        }
        exit(String(describing: message.body).hasPrefix("Error:") ? 1 : 0)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
config.userContentController.add(Receiver(), name: "bench")
let rect = NSRect(x: 0, y: 0, width: 1140, height: 800)
let window = NSWindow(contentRect: rect, styleMask: [.titled], backing: .buffered, defer: false)
let web = WKWebView(frame: rect, configuration: config)
window.contentView = web
window.center()
window.level = .floating
window.orderFrontRegardless()
DispatchQueue.main.async {
    app.activate(ignoringOtherApps: true)
    window.makeKeyAndOrderFront(nil)
}
web.load(URLRequest(url: URL(string: CommandLine.arguments[1])!))
let timeout = CommandLine.arguments.count > 2 ? Double(CommandLine.arguments[2]) ?? 90 : 90
DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { print("Benchmark timed out"); exit(1) }
app.run()
