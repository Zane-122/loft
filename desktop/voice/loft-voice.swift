// Turns speech into text for the Loft Mac app, with the speech recognition that is part of macOS 26 and later.
// It runs on this computer: no sound leaves it and none is saved.
//
//   loft-voice check  --lang en-US                      prints {"ok":true,"lang":"en-US"} or {"ok":false}
//   loft-voice listen --lang en-US --words '["Aadit"]'  reads 16 kHz, 16-bit mono sound from stdin until it closes,
//                                                       and prints a line of JSON for every bit of text
import AVFoundation
import Foundation
import Speech

func say(_ message: [String: Any]) {
    guard var line = try? JSONSerialization.data(withJSONObject: message) else { return }
    line.append(10)
    try? FileHandle.standardOutput.write(contentsOf: line)
}
func option(_ name: String) -> String? {
    guard let i = CommandLine.arguments.firstIndex(of: "--" + name), i + 1 < CommandLine.arguments.count else { return nil }
    return CommandLine.arguments[i + 1]
}

@available(macOS 26.0, *)
func bestLocale(_ wanted: String) async -> Locale? {
    guard SpeechTranscriber.isAvailable else { return nil }
    if let exact = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: wanted)) { return exact }
    let language = Locale(identifier: wanted).language.languageCode?.identifier // "en-SE" is still English
    return await SpeechTranscriber.supportedLocales.first { $0.language.languageCode?.identifier == language }
}

/// Reads the sound that comes in on stdin and passes it on in the format the recognition wants.
@available(macOS 26.0, *)
func readSound(as format: AVAudioFormat, into feed: AsyncStream<AnalyzerInput>.Continuation) {
    let incoming = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!
    let converter = format == incoming ? nil : AVAudioConverter(from: incoming, to: format)
    func pass(_ sound: Data) {
        let samples = sound.count / 2
        guard samples > 0, let buffer = AVAudioPCMBuffer(pcmFormat: incoming, frameCapacity: AVAudioFrameCount(samples)) else { return }
        buffer.frameLength = AVAudioFrameCount(samples)
        sound.withUnsafeBytes { raw in _ = memcpy(buffer.int16ChannelData![0], raw.baseAddress!, samples * 2) }
        guard let converter else { feed.yield(AnalyzerInput(buffer: buffer)); return }
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(samples) * format.sampleRate / incoming.sampleRate) + 64) else { return }
        var given = false
        var problem: NSError?
        converter.convert(to: out, error: &problem) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true; status.pointee = .haveData; return buffer
        }
        if problem == nil, out.frameLength > 0 { feed.yield(AnalyzerInput(buffer: out)) }
    }
    let most = 16_000 // half a second. The recognition skips most of a block that is many minutes long
    var left = Data()
    while true {
        let piece = FileHandle.standardInput.availableData
        if piece.isEmpty { break }
        left.append(piece)
        while left.count >= 2 { // a piece can end in the middle of a sample, which then waits for the next piece
            let n = min(most, left.count / 2 * 2)
            pass(Data(left.prefix(n)))
            left = Data(left.dropFirst(n))
        }
    }
    feed.finish()
}

@available(macOS 26.0, *)
func listen(_ wanted: String, words: [String]) async throws {
    guard let locale = await bestLocale(wanted) else { return say(["t": "error", "code": "unsupported"]) }
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
    // macOS fetches the language from Apple the first time. Sound that comes in meanwhile waits in the pipe, so nothing is lost.
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        let progress = Task {
            while !Task.isCancelled {
                say(["t": "prep", "p": request.progress.fractionCompleted])
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
        defer { progress.cancel() }
        try await request.downloadAndInstall()
    }
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { return say(["t": "error", "code": "unsupported"]) }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let context = AnalysisContext()
    context.contextualStrings[.general] = words
    try? await analyzer.setContext(context)
    let text = Task {
        for try await result in transcriber.results {
            say(["t": result.isFinal ? "final" : "live", "s": String(result.text.characters)])
        }
    }
    let (sound, feed) = AsyncStream.makeStream(of: AnalyzerInput.self)
    try await analyzer.start(inputSequence: sound)
    say(["t": "ready"])
    let reader = Thread { readSound(as: format, into: feed) }
    reader.start()
    // start() returns at once. The results end when the sound has ended and the last words are done.
    let ended = Task { while !reader.isFinished { try? await Task.sleep(for: .milliseconds(20)) } }
    await ended.value
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    try await text.value
}

let lang = option("lang") ?? Locale.current.identifier
let listening = CommandLine.arguments.contains("listen")
if #available(macOS 26.0, *) {
    if listening {
        let words = (option("words")?.data(using: .utf8)).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String] } ?? []
        do { try await listen(lang, words: words) } catch { say(["t": "error", "code": "other", "m": error.localizedDescription]) }
        say(["t": "end"])
    } else if let locale = await bestLocale(lang) {
        say(["ok": true, "lang": locale.identifier(.bcp47)])
    } else {
        say(["ok": false])
    }
} else {
    say(listening ? ["t": "error", "code": "unsupported"] : ["ok": false])
}
