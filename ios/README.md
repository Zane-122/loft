# Loft for iOS

A native iPhone/iPad app that wraps your team's hosted Loft workspace: app icon, server picker, edge-to-edge
layout, native dialogs, links that open in Safari. The web app does the real work, so server updates reach the
app instantly. (It uses the same mobile layout you get in Safari.)

## No Apple developer account? Use the home-screen app
Open your Loft address in Safari on the iPhone, tap **Share → Add to Home Screen**. You get the same layout,
icon and full-screen window, with nothing to install or sign.

## Build the native app
1. Install Xcode, then `brew install xcodegen`.
2. `cd ios && xcodegen && open Loft.xcodeproj`
3. In Xcode: select the **Loft** target → **Signing & Capabilities**, pick your team and change the bundle
   identifier (`dev.loft.Loft`) to one of your own. Run on your device or a simulator.
4. To share it with your team, archive and upload to TestFlight (needs a paid Apple developer account).

GitHub Actions compiles the app for the simulator on every change under `ios/` (see `.github/workflows/ios.yml`).

## Notes
- Push notifications are not included: they need an Apple developer account and a push service.
- `@claude` / `@chat` and the one-tap **Update with AI** button run your own Claude Code or Codex on a computer, so they
  stay in the desktop app. On the phone, ask your AI app to "Update the Loft idea map" instead.
