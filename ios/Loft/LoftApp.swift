import SwiftUI

// Loft for iOS: a native shell around your team's hosted Loft workspace.
// The web app does the real work; this adds a proper app icon, a server picker,
// edge-to-edge layout, native dialogs and links that open in Safari.
@main
struct LoftApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @AppStorage("loft.server") private var server = ""
    @State private var pageColor = Color(red: 0.094, green: 0.094, blue: 0.114)

    var body: some Scene {
        WindowGroup {
            Group {
                if let url = URL(string: server), !server.isEmpty {
                    WebScreen(server: url, onChangeServer: { server = "" })
                        .ignoresSafeArea(.container)   // but not the keyboard: the page shrinks above it, so nothing is left behind when it closes
                } else {
                    SetupView(onConnect: { server = $0 })
                }
            }
            .background(pageColor.ignoresSafeArea())
            .onReceive(NotificationCenter.default.publisher(for: .loftPageColor)) {
                if let c = $0.object as? UIColor {
                    pageColor = Color(c)
                    // the window itself sits behind the keyboard's rounded corners
                    for scene in UIApplication.shared.connectedScenes { for w in (scene as? UIWindowScene)?.windows ?? [] { w.backgroundColor = c } }
                }
            }
            .preferredColorScheme(.light)
        }
    }
}
