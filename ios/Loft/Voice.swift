import AVFoundation
import Speech
import UIKit

/// "Talk" in a note. The page asks for it; this listens to the microphone and sends the words back to the page.
/// The speech recognition is the one on the iPhone itself (iOS 26 and later): no sound leaves the phone and none is saved.
@MainActor final class Voice {
    /// Hands a message to the page and says whether the page took it.
    typealias Page = @MainActor ([String: Any], @escaping (Bool) -> Void) -> Void
    private let page: Page
    private var talk: AnyObject? // a Listener, which older versions of iOS don't know
    init(page: @escaping Page) { self.page = page }

    /// The page's messages: voice-start:{"lang":"en-US","words":["Aadit"]}, voice-stop (finish the last words) and voice-kill (throw away).
    func handle(_ message: String) {
        guard #available(iOS 26.0, *) else {
            if message.hasPrefix("voice-start:") { page(["t": "error", "code": "unsupported"]) { _ in } }
            return
        }
        if message.hasPrefix("voice-start:") {
            kill()
            let options = (try? JSONSerialization.jsonObject(with: Data(message.dropFirst(12).utf8))) as? [String: Any]
            let listener = Listener(page: page)
            talk = listener
            Task { await listener.start(language: options?["lang"] as? String ?? "en-US", words: options?["words"] as? [String] ?? []) }
        } else if message == "voice-stop" {
            guard let listener = talk as? Listener else { return page(["t": "end"]) { _ in } }
            Task { await listener.stop() }
        } else if message == "voice-kill" { kill() }
    }
    /// The page is gone or the person cancelled: stop at once.
    func kill() {
        if #available(iOS 26.0, *) { (talk as? Listener)?.kill() }
        talk = nil
    }
}

@available(iOS 26.0, *)
@MainActor class Listener {
    private let page: Voice.Page
    private let engine = AVAudioEngine()
    private let sound = Sound()
    private var analyzer: SpeechAnalyzer?
    private var reading: Task<Void, Error>?
    private var watching: [NSObjectProtocol] = []
    private var words: [String] = [] // what was said, in finished pieces
    private var taken = 0            // how many of them the page has
    private var over = false

    init(page: @escaping Voice.Page) { self.page = page }
    private func say(_ message: [String: Any]) { page(message) { _ in } }

    func start(language: String, words names: [String]) async {
        guard let locale = await Self.locale(for: language) else { return fail("unsupported") }
        guard await allowed() else { return fail("denied") }
        do {
            guard !over else { return }
            sound.onLevel = { [weak self] level in Task { @MainActor in self?.level(level) } }
            try openMicrophone(into: sound) // first, so nothing is lost while the rest gets ready
            let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
            try await download(for: transcriber)
            guard !over else { return }
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return fail("unsupported") }
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            self.analyzer = analyzer
            let context = AnalysisContext()
            context.contextualStrings[.general] = names
            try? await analyzer.setContext(context)
            reading = Task { [weak self] in
                for try await result in transcriber.results { self?.heard(String(result.text.characters), final: result.isFinal) }
            }
            try await analyzer.start(inputSequence: sound.stream(as: format))
            guard !over else { return }
            say(["t": "ready"])
        } catch let error as Problem { fail(error.code) } catch { fail("other", error.localizedDescription) }
    }
    struct Problem: Error { let code: String }

    /// Stops listening, waits for the last words and tells the page it's finished.
    func stop() async {
        guard !over else { return }
        over = true
        closeMicrophone()
        sound.finish()
        try? await analyzer?.finalizeAndFinishThroughEndOfInput()
        try? await reading?.value
        send()
        say(["t": "end"])
    }
    func kill() {
        guard !over else { return }
        over = true
        closeMicrophone()
        sound.finish()
        reading?.cancel()
        let analyzer = self.analyzer
        Task { await analyzer?.cancelAndFinishNow() }
    }
    private func fail(_ code: String, _ text: String = "") {
        guard !over else { return }
        kill()
        say(["t": "error", "code": code, "m": text])
    }

    // MARK: words

    private static func locale(for wanted: String) async -> Locale? {
        guard SpeechTranscriber.isAvailable else { return nil }
        if let exact = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: wanted)) { return exact }
        let language = Locale(identifier: wanted).language.languageCode?.identifier // "en-SE" is still English
        return await SpeechTranscriber.supportedLocales.first { $0.language.languageCode?.identifier == language }
    }
    /// iOS fetches the language from Apple the first time.
    private func download(for transcriber: SpeechTranscriber) async throws {
        guard let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) else { return }
        let progress = Task { [weak self] in
            while !Task.isCancelled {
                self?.say(["t": "prep", "p": request.progress.fractionCompleted])
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
        defer { progress.cancel() }
        try await request.downloadAndInstall()
    }
    private var inBackground: Bool { UIApplication.shared.applicationState == .background }
    private func heard(_ text: String, final: Bool) {
        if final { words.append(text); send() } else if !inBackground { say(["t": "live", "s": text]) }
    }
    /// The page sleeps while Loft is in the background, so everything it hasn't confirmed is sent again with the next piece.
    private func send() {
        guard taken < words.count else { return }
        let upTo = words.count
        page(["t": "sync", "from": taken, "segs": Array(words[taken...])]) { [weak self] ok in
            if ok, let self { self.taken = max(self.taken, upTo) }
        }
    }
    private func level(_ value: Float) { if !over, !inBackground { say(["t": "level", "v": value]) } }

    // MARK: microphone

    func allowed() async -> Bool { await AVAudioApplication.requestRecordPermission() }
    func openMicrophone(into sound: Sound) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default, options: [.allowBluetoothHFP])
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true)
        guard session.isInputAvailable else { throw Problem(code: "no-mic") }
        try tap(sound)
        UIApplication.shared.isIdleTimerDisabled = true // the screen stays on while someone talks
        let on = NotificationCenter.default
        watching = [
            // Another microphone, such as AirPods: go on with that one.
            on.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, !self.over else { return }
                    do { try self.tap(sound) } catch { await self.stop() }
                }
            },
            // A phone call or another app that records: keep what was said and stop.
            on.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] n in
                guard n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else { return }
                Task { @MainActor in await self?.stop() }
            },
            on.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.send() }
            },
        ]
    }
    private func tap(_ sound: Sound) throws {
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw Problem(code: "no-mic") }
        engine.inputNode.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: format) { buffer, _ in sound.take(buffer) }
        engine.prepare()
        try engine.start()
    }
    func closeMicrophone() {
        guard !watching.isEmpty else { return }
        watching.forEach { NotificationCenter.default.removeObserver($0) }
        watching = []
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        UIApplication.shared.isIdleTimerDisabled = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// Carries sound from the microphone, in whatever form it comes, to the speech recognition. Sound that comes in early waits its turn.
@available(iOS 26.0, *)
final class Sound: @unchecked Sendable {
    private let small = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    private let (buffers, feed) = AsyncStream.makeStream(of: AVAudioPCMBuffer.self)
    private let lock = NSLock()
    private var converter: AVAudioConverter?
    var onLevel: (@Sendable (Float) -> Void)?

    func take(_ buffer: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        if converter?.inputFormat != buffer.format { converter = AVAudioConverter(from: buffer.format, to: small) }
        guard let converter, let out = Self.convert(buffer, with: converter) else { return }
        feed.yield(out)
        guard let onLevel, let samples = out.int16ChannelData?[0], out.frameLength > 0 else { return }
        var sum: Float = 0
        for i in 0..<Int(out.frameLength) { let v = Float(samples[i]) / 32768; sum += v * v }
        onLevel((sum / Float(out.frameLength)).squareRoot())
    }
    func finish() { feed.finish() }
    func stream(as format: AVAudioFormat) -> AsyncStream<AnalyzerInput> {
        let converter = format == small ? nil : AVAudioConverter(from: small, to: format)
        var incoming = buffers.makeAsyncIterator()
        return AsyncStream {
            while let buffer = await incoming.next() {
                guard let converter else { return AnalyzerInput(buffer: buffer) }
                if let out = Self.convert(buffer, with: converter) { return AnalyzerInput(buffer: out) }
            }
            return nil
        }
    }
    private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter) -> AVAudioPCMBuffer? {
        let room = Double(buffer.frameLength) * converter.outputFormat.sampleRate / converter.inputFormat.sampleRate
        guard let out = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: AVAudioFrameCount(room) + 64) else { return nil }
        var given = false
        var problem: NSError?
        converter.convert(to: out, error: &problem) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true; status.pointee = .haveData; return buffer
        }
        return problem == nil && out.frameLength > 0 ? out : nil
    }
}
