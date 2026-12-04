import AVFAudio
import Foundation
import Speech

@available(macOS 26.0, *)
private enum LectureSpeechError: LocalizedError {
    case unavailable, needsModel, invalidAudio, silent, tooLong

    var errorDescription: String? {
        switch self {
        case .unavailable: return "On-device transcription is unavailable for this language."
        case .needsModel: return "Download this speech language to transcribe offline."
        case .invalidAudio: return "Choose a readable audio file up to four hours long."
        case .silent: return "No speech was recognized in this recording."
        case .tooLong: return "The transcript exceeds the 2 MiB project limit."
        }
    }
}

/// Audio and model assets stay under Apple's on-device Speech service. No microphone access is used here.
@available(macOS 26.0, *)
@objc(MellyFileTranscriber)
@MainActor
public final class LectureTranscriber: NSObject {
    private var task: Task<Void, Never>?

    @objc(startAtURL:language:allowDownload:progress:completion:)
    public func start(url: URL, language: String, allowDownload: Bool,
                      progress: @escaping (String) -> Void, completion: @escaping (Int, String) -> Void) {
        task = Task {
            do {
                try Task.checkCancellation()
                let text = try await Self.transcript(url: url, language: language,
                                                     allowDownload: allowDownload, progress: progress)
                try Task.checkCancellation()
                completion(1, text)
            } catch is CancellationError {
                completion(0, "")
            } catch LectureSpeechError.unavailable {
                completion(2, "")
            } catch LectureSpeechError.needsModel {
                completion(3, "")
            } catch {
                completion(-1, error.localizedDescription)
            }
        }
    }

    @objc public func cancel() {
        task?.cancel()
        task = nil
    }

    static func transcript(url: URL, language: String, allowDownload: Bool,
                           progress: @escaping @MainActor (String) -> Void) async throws -> String {
        let audio = try AVAudioFile(forReading: url)
        let rate = audio.processingFormat.sampleRate
        guard rate.isFinite, rate > 0, rate <= 192_000, audio.processingFormat.channelCount <= 8,
              audio.length > 0, Double(audio.length) / rate <= 4 * 60 * 60 else {
            throw LectureSpeechError.invalidAudio
        }
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)) else {
            throw LectureSpeechError.unavailable
        }
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        let assets = await AssetInventory.status(forModules: [transcriber])
        guard assets != .unsupported else { throw LectureSpeechError.unavailable }
        if assets != .installed, let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
            guard allowDownload else { throw LectureSpeechError.needsModel }
            try Task.checkCancellation()
            progress("Downloading speech language…")
            try await withTaskCancellationHandler {
                try await request.downloadAndInstall()
            } onCancel: {
                request.progress.cancel()
            }
        }
        try Task.checkCancellation()
        progress("Transcribing on this Mac…")
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let total = Int(Double(audio.length) / rate)
        return try await withTaskCancellationHandler {
            do {
                try await analyzer.start(inputAudioFile: audio, finishAfterFile: true)
                var text = ""
                var bytes = 0
                for try await result in transcriber.results where result.isFinal {
                    try Task.checkCancellation()
                    let words = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !words.isEmpty else { continue }
                    let time = result.range.start.seconds
                    let second = time.isFinite ? Int(min(Double(total), max(0, time))) : 0
                    let line = String(format: "[%d:%02d] %@\n", second / 60, second % 60, words)
                    bytes += line.utf8.count
                    guard bytes <= 2 * 1024 * 1024 else { throw LectureSpeechError.tooLong }
                    text += line
                    progress(String(format: "%d:%02d of %d:%02d", second / 60, second % 60, total / 60, total % 60))
                }
                try Task.checkCancellation()
                guard !text.isEmpty else { throw LectureSpeechError.silent }
                return text
            } catch {
                await analyzer.cancelAndFinishNow()
                throw error
            }
        } onCancel: {
            Task { await analyzer.cancelAndFinishNow() }
        }
    }
}
