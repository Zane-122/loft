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

## TestFlight from GitHub (no Xcode needed)
One-time setup, then every version tag (`git tag v1.3.0 && git push --tags`) or a manual run of **iOS to TestFlight** signs the app and uploads it.
1. developer.apple.com → Certificates, Identifiers & Profiles → **Identifiers** → + → App IDs → App: register a Bundle ID of your own (for example `com.yourcompany.loft`).
2. appstoreconnect.apple.com → **Apps** → + → New App: iOS, name Loft, pick that Bundle ID.
3. App Store Connect → **Users and Access → Integrations → App Store Connect API** → generate a key with the **Admin** role. Download the `.p8` (only once) and note the Key ID and the Issuer ID.
4. Add GitHub secrets (run these in a terminal in the repo; the `.p8` never goes through chat):
   `gh secret set ASC_KEY_ID`, `gh secret set ASC_ISSUER_ID`, `gh secret set ASC_KEY_P8 < AuthKey_XXXX.p8`, `gh secret set APPLE_TEAM_ID` (Membership page), `gh secret set IOS_BUNDLE_ID`.
5. Run the workflow. After a few minutes the build appears in App Store Connect → TestFlight; add your team under Internal Testing and they install through the TestFlight app.

Until the secrets exist the workflow skips itself, so desktop release tags still work.

GitHub Actions compiles the app for the simulator on every change under `ios/` (see `.github/workflows/ios.yml`).

## Notes
- Push notifications are not included: they need an Apple developer account and a push service.
- `@claude` / `@chat` and the one-tap **Update with AI** button run your own Claude Code or Codex on a computer, so they
  stay in the desktop app. On the phone, ask your AI app to "Update the Loft idea map" instead.
