import SwiftUI

/// First-run screen: asks for the address of your Loft workspace and checks it before saving.
struct SetupView: View {
    var onConnect: (String) -> Void
    @State private var text = ""
    @State private var checking = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            ZStack {
                RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Color(red: 0.357, green: 0.357, blue: 0.839))
                Text("L").font(.system(size: 34, weight: .bold)).foregroundColor(.white)
            }
            .frame(width: 68, height: 68)
            Text("Connect to your Loft").font(.title2.weight(.semibold)).foregroundColor(.white)
            Text("Enter the address your team uses, for example loft.yourcompany.com.")
                .font(.subheadline).foregroundColor(.white.opacity(0.6)).multilineTextAlignment(.center)
            TextField("loft.yourcompany.com", text: $text)
                .textInputAutocapitalization(.never).autocorrectionDisabled(true)
                .keyboardType(.URL).textContentType(.URL).submitLabel(.go)
                .focused($focused)
                .onSubmit { connect() }
                .padding(14)
                .background(Color.white.opacity(0.1)).cornerRadius(12)
                .foregroundColor(.white)
            if let error { Text(error).font(.footnote).foregroundColor(Color(red: 1, green: 0.55, blue: 0.55)).multilineTextAlignment(.center) }
            Button(action: connect) {
                HStack { if checking { ProgressView().tint(.white) }; Text(checking ? "Checking…" : "Connect").fontWeight(.semibold) }
                    .frame(maxWidth: .infinity).padding(14)
                    .background(Color(red: 0.357, green: 0.357, blue: 0.839)).foregroundColor(.white).cornerRadius(12)
            }
            .disabled(checking || text.trimmingCharacters(in: .whitespaces).isEmpty)
            Spacer()
            Spacer()
        }
        .padding(.horizontal, 28)
        .frame(maxWidth: 460)
        .onAppear { focused = true }
    }

    private func normalized() -> URL? {
        var s = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if !s.lowercased().hasPrefix("http://") && !s.lowercased().hasPrefix("https://") {
            let local = s.hasPrefix("localhost") || s.hasPrefix("127.0.0.1") || s.hasPrefix("192.168.") || s.hasPrefix("10.")
            s = (local ? "http://" : "https://") + s
        }
        while s.hasSuffix("/") { s.removeLast() }
        guard let url = URL(string: s), url.host != nil else { return nil }
        return url
    }

    private func connect() {
        guard let url = normalized() else { error = "That doesn't look like a web address."; return }
        error = nil; checking = true
        var req = URLRequest(url: url.appendingPathComponent("healthz")); req.timeoutInterval = 12
        URLSession.shared.dataTask(with: req) { _, resp, err in
            DispatchQueue.main.async {
                checking = false
                if let http = resp as? HTTPURLResponse, http.statusCode == 200 { onConnect(url.absoluteString) }
                else { error = err != nil ? "Couldn't reach that address. Check it and your connection." : "That address didn't answer like a Loft workspace." }
            }
        }.resume()
    }
}
