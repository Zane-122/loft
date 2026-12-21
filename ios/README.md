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

### One certificate for CI
Each GitHub run is a brand-new Mac, so if it has no certificate of yours Xcode makes a new one every time, and Apple stops you at its limit ("maximum number of certificates"). Give CI your own certificates once and it reuses them forever:

1. On your Mac open Xcode → Settings → Accounts → your team → **Manage Certificates…** → **+** → **Apple Development**, and again **+** → **Apple Distribution** (skip any you already have; they must show here, not just on the website, because they need their private key on this Mac).
2. Open **Keychain Access** → **My Certificates**. Select the **Apple Development: …** and **Apple Distribution: …** rows together (Cmd-click), right-click → **Export 2 items…**, save as `loft-signing.p12` and choose a password.
3. Add them as GitHub secrets from a terminal in the repo (neither the file nor the password goes through chat):
   `base64 -i loft-signing.p12 | gh secret set IOS_CERT_P12` and `gh secret set IOS_CERT_PASSWORD`.
4. Delete `loft-signing.p12` afterwards, or keep it somewhere private. It is your signing identity.
5. Never revoke these two certificates. Revoking the "Developer ID Application" one would break the Mac app, so leave that alone too.

Until the secrets exist the workflow skips itself (with a warning on the run), so desktop release tags still work.

GitHub Actions compiles the app for the simulator on every change under `ios/` (see `.github/workflows/ios.yml`).

## Push notifications
The app sends real push notifications (they arrive with the app closed) when someone mentions you, uses @everyone, or replies in a thread you are in. One-time setup:
1. developer.apple.com → Certificates, Identifiers & Profiles → **Keys** → + → tick **Apple Push Notifications service (APNs)** → download the `.p8` (only once) and note its Key ID. This is a different key from the App Store Connect one.
2. **Identifiers** → your app's Bundle ID → make sure **Push Notifications** is ticked (Xcode normally does this by itself on the next build).
3. On the server (Railway → Variables) set `APNS_KEY_P8` (the whole contents of the `.p8`), `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_BUNDLE_ID` (the same Bundle ID as `IOS_BUNDLE_ID`). Without them push stays off and nothing else changes.
4. Tag a new version so TestFlight gets the build. Open the app, allow notifications, then tap the 🔔 and **Send a test**.

## Notes
- `@claude` / `@chat` and the one-tap **Update with AI** button run your own Claude Code or Codex on a computer, so they
  stay in the desktop app. On the phone, ask your AI app to "Update the Loft idea map" instead.
