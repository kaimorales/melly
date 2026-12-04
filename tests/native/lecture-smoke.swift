import Foundation

// Run against the actual Swift bridge with synthetic audio and already installed speech assets.
@main struct LectureSmoke {
    @MainActor static func main() async throws {
        guard #available(macOS 26, *), CommandLine.arguments.count == 2 else { exit(2) }
        let audio = URL(fileURLWithPath: CommandLine.arguments[1])
        let session = LectureTranscriber()
        func run(cancel: Bool) async -> (Int, String) {
            await withCheckedContinuation { finished in
                session.start(url: audio, language: "en-US", allowDownload: false, progress: { _ in }) { code, text in
                    finished.resume(returning: (code, text))
                }
                if cancel { session.cancel() }
            }
        }
        let (code, text) = await run(cancel: false)
        guard code == 1, text.hasPrefix("[0:00]"), text.localizedCaseInsensitiveContains("planet"),
              text.localizedCaseInsensitiveContains("orbit") else {
            print("Could not verify transcription. An installed US English speech language is required. Result \(code).")
            exit(1)
        }
        guard await run(cancel: true).0 == 0 else { exit(1) }
        print("Verified time-stamped local transcription and cancellation.")
    }
}
