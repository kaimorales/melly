#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <Speech/Speech.h>
#ifdef MELLY_MODERN_SPEECH
#import "MellySpeech.h"
#endif

// Rust supplies an NSURL selected with a native panel. Everything below remains on this Mac.
typedef void (*LectureCompletion)(void *, int, const char *);
@class MellyLecture;
static MellyLecture *activeLecture;

@interface MellyLecture : NSObject <AVAudioRecorderDelegate>
@property(nonatomic) LectureCompletion complete;
@property(nonatomic) void *context;
@property(nonatomic, strong) NSURL *url;
@property(nonatomic, strong) NSLocale *locale;
@property(nonatomic, strong) NSPanel *panel;
@property(nonatomic, strong) NSTextField *status;
@property(nonatomic, strong) NSTimer *clock;
@property(nonatomic, strong) AVAudioRecorder *recorder;
@property(nonatomic, strong) AVAudioFile *audio;
@property(nonatomic, strong) SFSpeechRecognizer *recognizer;
@property(nonatomic, strong) SFSpeechRecognitionTask *task;
@property(nonatomic, strong) NSMutableString *transcript;
@property(nonatomic) NSUInteger generation;
#ifdef MELLY_MODERN_SPEECH
@property(nonatomic, strong) MellyFileTranscriber *modern API_AVAILABLE(macos(26.0));
#endif
@end

@implementation MellyLecture
- (void)finish:(int)result text:(NSString *)text {
    if (!self.complete) return;
    LectureCompletion callback = self.complete;
    void *context = self.context;
    self.complete = NULL;
    self.generation++;
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    [self.clock invalidate];
    self.recorder.delegate = nil;
    [self.recorder stop];
#ifdef MELLY_MODERN_SPEECH
    if (@available(macOS 26.0, *)) { [self.modern cancel]; self.modern = nil; }
#endif
    if (self.panel.attachedSheet) [self.panel endSheet:self.panel.attachedSheet returnCode:NSModalResponseCancel];
    [self.task cancel];
    self.task = nil;
    [self.panel close];
    activeLecture = nil;
    callback(context, result, text.UTF8String ?: "");
}
- (void)cancel:(id)sender { [self finish:0 text:@""]; }
- (void)windowClosed:(NSNotification *)notification {
    if (self.recorder.isRecording) [self stop:nil];
    else if (!self.recorder) [self finish:0 text:@""];
}
- (void)stop:(id)sender {
    if (!self.recorder.isRecording) return;
    // AVAudioRecorder.stop closes the file. Complete after the stop in finish:
    // so Rust can promote it before the application exits.
    [self finish:1 text:@""];
}
- (void)audioRecorderDidFinishRecording:(AVAudioRecorder *)recorder successfully:(BOOL)flag {
    [self finish:flag ? 1 : -1 text:flag ? @"" : @"The microphone recording was interrupted."];
}
- (void)audioRecorderEncodeErrorDidOccur:(AVAudioRecorder *)recorder error:(NSError *)error {
    [self finish:-1 text:@"Audio encoding stopped. Check the microphone and available storage."];
}
- (void)showControls:(BOOL)recording {
    if (self.panel) return;
    self.panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 320, 102)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskUtilityWindow
        backing:NSBackingStoreBuffered defer:NO];
    self.panel.releasedWhenClosed = NO;
    self.panel.title = recording ? @"Recording lecture" : @"Transcribing on this Mac";
    self.panel.floatingPanel = YES;
    self.panel.hidesOnDeactivate = YES;
    self.status = [NSTextField labelWithString:recording ? @"Recording · 0:00" : @"Preparing audio…"];
    NSButton *cancel = [NSButton buttonWithTitle:recording ? @"Discard" : @"Cancel" target:self action:@selector(cancel:)];
    NSStackView *buttons = [NSStackView stackViewWithViews:@[cancel]];
    if (recording) {
        NSButton *stop = [NSButton buttonWithTitle:@"Stop and save" target:self action:@selector(stop:)];
        [buttons addArrangedSubview:stop];
    }
    NSStackView *stack = [NSStackView stackViewWithViews:@[self.status, buttons]];
    stack.orientation = NSUserInterfaceLayoutOrientationVertical;
    stack.alignment = NSLayoutAttributeLeading; stack.spacing = 12;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    NSView *view = self.panel.contentView;
    [view addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.leadingAnchor constraintEqualToAnchor:view.leadingAnchor constant:18],
        [stack.centerYAnchor constraintEqualToAnchor:view.centerYAnchor],
        [stack.trailingAnchor constraintLessThanOrEqualToAnchor:view.trailingAnchor constant:-12]
    ]];
    [self.panel center];
    [self.panel orderFront:nil];
}
- (void)record {
    [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL allowed) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self.complete) return;
            if (!allowed) { [self finish:-1 text:@"Allow microphone access for Melly in System Settings to record."]; return; }
            NSDictionary *settings = @{AVFormatIDKey:@(kAudioFormatMPEG4AAC), AVSampleRateKey:@44100,
                AVNumberOfChannelsKey:@1, AVEncoderBitRateKey:@64000};
            self.recorder = [[AVAudioRecorder alloc] initWithURL:self.url settings:settings error:NULL];
            self.recorder.delegate = self;
            if (![self.recorder recordForDuration:4 * 60 * 60]) {
                [self finish:-1 text:@"Could not start the microphone. Check the input device and storage."]; return;
            }
            [self showControls:YES];
            self.clock = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(__unused NSTimer *timer) {
                NSInteger seconds = (NSInteger)self.recorder.currentTime;
                self.status.stringValue = [NSString stringWithFormat:@"Recording · %ld:%02ld", seconds / 60, seconds % 60];
            }];
        });
    }];
}
- (void)transcribe {
#ifdef MELLY_MODERN_SPEECH
    if (@available(macOS 26.0, *)) {
        [self showControls:NO];
        [self transcribeModern:NO];
        return;
    }
#endif
    [self transcribeLegacy];
}

#ifdef MELLY_MODERN_SPEECH
- (void)transcribeModern:(BOOL)allowDownload API_AVAILABLE(macos(26.0)) {
    self.modern = [[MellyFileTranscriber alloc] init];
    __weak MellyLecture *weakSelf = self;
    [self.modern startAtURL:self.url language:self.locale.localeIdentifier allowDownload:allowDownload
        progress:^(NSString *status) {
            if (weakSelf.complete) weakSelf.status.stringValue = status;
        } completion:^(NSInteger code, NSString *text) {
            MellyLecture *session = weakSelf;
            if (!session.complete) return;
            session.modern = nil;
            if (code == 2) {
                [session transcribeLegacy];
            } else if (code == 3) {
                NSAlert *alert = [[NSAlert alloc] init];
                alert.messageText = @"Download a speech language?";
                NSString *name = [NSLocale.currentLocale localizedStringForLocaleIdentifier:session.locale.localeIdentifier] ?: session.locale.localeIdentifier;
                alert.informativeText = [NSString stringWithFormat:@"Apple’s %@ speech model is needed to transcribe on this Mac. Your audio stays on this Mac.", name];
                [alert addButtonWithTitle:@"Download language"];
                [alert addButtonWithTitle:@"Cancel"];
                [alert beginSheetModalForWindow:session.panel completionHandler:^(NSModalResponse response) {
                    if (!session.complete) return;
                    if (response == NSAlertFirstButtonReturn) [session transcribeModern:YES];
                    else [session finish:0 text:@""];
                }];
            } else {
                [session finish:(int)code text:text];
            }
        }];
}
#endif

- (void)transcribeLegacy {
    self.recognizer = [[SFSpeechRecognizer alloc] initWithLocale:self.locale];
    if (!self.recognizer.supportsOnDeviceRecognition) {
        [self finish:-1 text:@"On-device speech recognition is unavailable for this language. Your audio stays on disk. Try an installed speech language or paste a transcript."];
        return;
    }
    self.recognizer.queue = NSOperationQueue.mainQueue;
    [SFSpeechRecognizer requestAuthorization:^(SFSpeechRecognizerAuthorizationStatus status) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self.complete) return;
            if (status != SFSpeechRecognizerAuthorizationStatusAuthorized) {
                [self finish:-1 text:@"Allow Speech Recognition for Melly in System Settings to transcribe on this Mac."]; return;
            }
            [self showControls:NO];
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                AVAudioFile *audio = [[AVAudioFile alloc] initForReading:self.url error:NULL];
                double rate = audio.processingFormat.sampleRate;
                BOOL supported = audio && rate > 0 && rate <= 192000 && audio.processingFormat.channelCount <= 8
                    && audio.length > 0 && audio.length / rate <= 4 * 60 * 60;
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!self.complete) return;
                    if (!supported) { [self finish:-1 text:@"Choose a readable audio file up to four hours long."]; return; }
                    self.audio = audio;
                    self.transcript = [NSMutableString string];
                    [self nextChunk];
                });
            });
        });
    }];
}
- (void)nextChunk {
    AVAudioFile *audio = self.audio;
    AVAudioFramePosition start = audio.framePosition;
    double rate = audio.processingFormat.sampleRate;
    if (start >= audio.length) {
        if (!self.transcript.length) { [self finish:-1 text:@"No speech was recognized in this recording."]; return; }
        [self finish:1 text:self.transcript]; return;
    }
    NSInteger seconds = (NSInteger)(start / rate);
    NSInteger total = (NSInteger)ceil(audio.length / rate);
    self.status.stringValue = [NSString stringWithFormat:@"%ld:%02ld of %ld:%02ld", seconds / 60, seconds % 60, total / 60, total % 60];
    // Short requests cover long lectures without holding a whole decoded recording in memory.
    AVAudioFrameCount maxFrames = (16 * 1024 * 1024) / (sizeof(float) * MAX(1, audio.processingFormat.channelCount));
    AVAudioFrameCount frames = (AVAudioFrameCount)MIN(audio.length - start, MIN(maxFrames, rate * 40));
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ @autoreleasepool {
        AVAudioPCMBuffer *pcm = [[AVAudioPCMBuffer alloc] initWithPCMFormat:audio.processingFormat frameCapacity:frames];
        BOOL read = pcm && [audio readIntoBuffer:pcm frameCount:frames error:NULL] && pcm.frameLength > 0;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!self.complete) return;
            if (!read) { [self finish:-1 text:@"Could not decode the next part of the recording."]; return; }
            SFSpeechAudioBufferRecognitionRequest *request = [[SFSpeechAudioBufferRecognitionRequest alloc] init];
            request.requiresOnDeviceRecognition = YES;
            request.shouldReportPartialResults = NO;
            NSUInteger token = ++self.generation;
            self.task = [self.recognizer recognitionTaskWithRequest:request resultHandler:^(SFSpeechRecognitionResult *result, NSError *error) {
                if (self.generation != token || !self.complete) return;
                if (!error && !result.isFinal) return;
                self.generation++;
                self.task = nil;
                BOOL silence = [error.domain isEqual:@"kAFAssistantErrorDomain"] && error.code == 1110;
                if (error && !silence) { [self finish:-1 text:@"On-device transcription was interrupted. The original audio is available to retry."]; return; }
                NSString *words = result.bestTranscription.formattedString;
                if (words.length) [self.transcript appendFormat:@"[%ld:%02ld] %@\n", seconds / 60, seconds % 60, words];
                [self nextChunk];
            }];
            [request appendAudioPCMBuffer:pcm];
            [request endAudio];
            __weak MellyLecture *weakSelf = self;
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
                MellyLecture *session = weakSelf;
                if (session.generation == token) [session finish:-1 text:@"Speech recognition timed out. Your audio is available to retry."];
            });
        });
    }});
}
@end

void melly_lecture_finish_for_quit(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [activeLecture windowClosed:nil];
    });
}

void melly_lecture(NSWindow *window, const char *path, const char *locale, bool record,
                   void *context, LectureCompletion complete) {
    if (activeLecture) { complete(context, -1, "Finish the current lecture capture first."); return; }
    MellyLecture *session = [[MellyLecture alloc] init];
    session.url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
    session.locale = [NSLocale localeWithLocaleIdentifier:[NSString stringWithUTF8String:locale]];
    session.context = context;
    session.complete = complete;
    activeLecture = session;
    [[NSNotificationCenter defaultCenter] addObserver:session selector:@selector(windowClosed:) name:NSWindowWillCloseNotification object:window];
    if (record) [session record]; else [session transcribe];
}
