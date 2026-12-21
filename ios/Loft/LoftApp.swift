import SwiftUI

// Loft for iOS: a native shell around your team's hosted Loft workspace.
// The web app does the real work; this adds a proper app icon, a server picker,
// edge-to-edge layout, native dialogs and links that open in Safari.
@main
struct LoftApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @AppStorage("loft.server") private var server = ""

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
            .background(Color(red: 0.094, green: 0.094, blue: 0.114).ignoresSafeArea())
            .preferredColorScheme(.light)
        }
    }
}
