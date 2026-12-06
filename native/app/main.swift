// Gnomus Chess for macOS: a native window around the WebGL game, with the
// Apple Intelligence coach served in-process from a loopback-only server.
// Must not break: the fixed port (page origin = saved settings) and the self-test hook (app/SelfTest.swift).
import AppKit
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    /// A fixed port keeps the page origin stable, so saved settings survive relaunches.
    private static let preferredPort: UInt16 = 47_123

    private var window: NSWindow!
    private var server: CoachServer!
#if SELFTEST
    private var selfTest: SelfTest?
#endif

    func applicationDidFinishLaunching(_ note: Notification) {
        let web = Bundle.main.resourceURL!.appendingPathComponent("web")
        server = CoachServer(root: web)
        server.start(preferred: Self.preferredPort) { [weak self] result in
            switch result {
            case .success(let port): self?.openWindow(port: port)
            case .failure(let error): self?.stop(because: error)
            }
        }
    }

    /// The server could not start, or stopped: without it the page has nothing to load from.
    private func stop(because error: Error) {
        let alert = NSAlert()
        alert.messageText = window == nil ? "Gnomus Chess could not start" : "Gnomus Chess lost its local server"
        alert.informativeText = "\(error)"
        alert.runModal()
        NSApp.terminate(nil)
    }

    private func openWindow(port: UInt16) {
        guard window == nil else { return }
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
#if SELFTEST
        selfTest = SelfTest.requested(adding: config)
#endif
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = self
        view.underPageBackgroundColor = .black
        view.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/?app=1")!))

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "gnomus chess"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = .black
        window.minSize = NSSize(width: 900, height: 600)
        window.contentView = view
        window.center()
        window.setFrameAutosaveName("GnomusChessMain")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

#if SELFTEST
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { selfTest?.run(in: webView) }
#endif

    // Links that leave the game open in the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = action.request.url, url.host != "127.0.0.1", action.navigationType == .linkActivated {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        } else {
            decisionHandler(.allow)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

func makeMenu() -> NSMenu {
    let main = NSMenu()
    func submenu(_ title: String, _ items: [NSMenuItem]) {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        let menu = NSMenu(title: title)
        items.forEach(menu.addItem)
        item.submenu = menu
        main.addItem(item)
    }
    func item(_ title: String, _ action: Selector?, _ key: String,
              _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
        i.keyEquivalentModifierMask = mods
        return i
    }
    submenu("Gnomus Chess", [
        item("About Gnomus Chess", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
        .separator(),
        item("Hide Gnomus Chess", #selector(NSApplication.hide(_:)), "h"),
        item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
        .separator(),
        item("Quit Gnomus Chess", #selector(NSApplication.terminate(_:)), "q"),
    ])
    submenu("Edit", [
        item("Undo", Selector(("undo:")), "z"),
        item("Redo", Selector(("redo:")), "z", [.command, .shift]),
        .separator(),
        item("Cut", #selector(NSText.cut(_:)), "x"),
        item("Copy", #selector(NSText.copy(_:)), "c"),
        item("Paste", #selector(NSText.paste(_:)), "v"),
        item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    submenu("View", [item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])])
    submenu("Window", [
        item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
        item("Close", #selector(NSWindow.performClose(_:)), "w"),
    ])
    return main
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.mainMenu = makeMenu()
app.run()
