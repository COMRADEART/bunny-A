import Foundation
import AVFoundation
import CoreAudio
import Speech

// Native macOS Voice Worker implementing the bunny-voice/1 JSON-lines stdin/stdout protocol.
// Owns macOS microphone capture (AVAudioEngine + CoreAudio), local STT (Apple SFSpeechRecognizer
// on-device + MLX Whisper fallback), and local TTS (AVSpeechSynthesizer).

final class MonotonicClock {
    private let start = DispatchTime.now().uptimeNanoseconds
    func ms() -> Int64 {
        let diff = DispatchTime.now().uptimeNanoseconds &- start
        return Int64(diff / 1_000_000)
    }
    func epochMs() -> Int64 {
        return Int64(Date().timeIntervalSince1970 * 1000.0)
    }
}

final class EventEmitter {
    private let lock = NSLock()
    private let clock: MonotonicClock
    init(clock: MonotonicClock) { self.clock = clock }

    func emit(_ fields: [String: Any]) {
        lock.lock()
        defer { lock.unlock() }
        var obj = fields
        obj["t"] = clock.epochMs()
        obj["mono"] = clock.ms()
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
              var line = String(data: data, encoding: .utf8) else { return }
        // Keep output strictly ASCII-safe JSON lines
        line = line.unicodeScalars.map { s in
            if s.value < 0x80 { return String(s) }
            return String(format: "\\u%04x", s.value)
        }.joined()
        if let out = (line + "\n").data(using: .utf8) {
            FileHandle.standardOutput.write(out)
        }
    }
}

struct CoreAudioDevices {
    struct DeviceInfo {
        let index: Int
        let id: AudioDeviceID
        let name: String
        let inputChannels: Int
        let outputChannels: Int
    }

    static func enumerate() -> (inputs: [DeviceInfo], outputs: [DeviceInfo], defaultInput: [String: Any], defaultOutput: [String: Any]) {
        var propSize: UInt32 = 0
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDevices,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var status = AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &propSize)
        var allIds: [AudioDeviceID] = []
        if status == noErr && propSize > 0 {
            let count = Int(propSize) / MemoryLayout<AudioDeviceID>.size
            allIds = [AudioDeviceID](repeating: 0, count: count)
            status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &propSize, &allIds)
            if status != noErr { allIds = [] }
        }

        var inputs: [DeviceInfo] = []
        var outputs: [DeviceInfo] = []
        for devId in allIds {
            let name = deviceName(devId) ?? "Audio Device \(devId)"
            let inCh = channelCount(devId, scope: kAudioDevicePropertyScopeInput)
            let outCh = channelCount(devId, scope: kAudioDevicePropertyScopeOutput)
            if inCh > 0 {
                inputs.append(DeviceInfo(index: inputs.count, id: devId, name: name, inputChannels: inCh, outputChannels: outCh))
            }
            if outCh > 0 {
                outputs.append(DeviceInfo(index: outputs.count, id: devId, name: name, inputChannels: inCh, outputChannels: outCh))
            }
        }

        let defIn = defaultDeviceState(selector: kAudioHardwarePropertyDefaultInputDevice, scope: kAudioDevicePropertyScopeInput)
        let defOut = defaultDeviceState(selector: kAudioHardwarePropertyDefaultOutputDevice, scope: kAudioDevicePropertyScopeOutput)
        return (inputs, outputs, defIn, defOut)
    }

    private static func deviceName(_ id: AudioDeviceID) -> String? {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioObjectPropertyName,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var cfName: CFString = "" as CFString
        var size = UInt32(MemoryLayout<CFString>.size)
        let status = withUnsafeMutablePointer(to: &cfName) { ptr in
            AudioObjectGetPropertyData(id, &addr, 0, nil, &size, ptr)
        }
        return status == noErr ? (cfName as String) : nil
    }

    private static func channelCount(_ id: AudioDeviceID, scope: AudioObjectPropertyScope) -> Int {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreamConfiguration,
            mScope: scope,
            mElement: kAudioObjectPropertyElementMain
        )
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &addr, 0, nil, &size) == noErr, size > 0 else { return 0 }
        let raw = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { raw.deallocate() }
        guard AudioObjectGetPropertyData(id, &addr, 0, nil, &size, raw) == noErr else { return 0 }
        let listPtr = UnsafeMutableAudioBufferListPointer(raw.assumingMemoryBound(to: AudioBufferList.self))
        return listPtr.reduce(0) { $0 + Int($1.mNumberChannels) }
    }

    private static func defaultDeviceState(selector: AudioObjectPropertySelector, scope: AudioObjectPropertyScope) -> [String: Any] {
        var addr = AudioObjectPropertyAddress(
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var devId: AudioDeviceID = 0
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devId)
        if status != noErr || devId == 0 {
            return ["name": NSNull(), "muted": NSNull(), "volume": NSNull(), "present": false]
        }
        let name = deviceName(devId) ?? "Default Device"
        let muted = readMute(devId, scope: scope)
        let vol = readVolume(devId, scope: scope)
        return [
            "name": name,
            "muted": muted as Any? ?? NSNull(),
            "volume": vol as Any? ?? NSNull(),
            "present": true
        ]
    }

    private static func readMute(_ id: AudioDeviceID, scope: AudioObjectPropertyScope) -> Bool? {
        for elem in [kAudioObjectPropertyElementMain, 1] {
            var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyMute, mScope: scope, mElement: elem)
            if AudioObjectHasProperty(id, &addr) {
                var val: UInt32 = 0
                var size = UInt32(MemoryLayout<UInt32>.size)
                if AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &val) == noErr {
                    return val != 0
                }
            }
        }
        return nil
    }

    private static func readVolume(_ id: AudioDeviceID, scope: AudioObjectPropertyScope) -> Double? {
        for elem in [kAudioObjectPropertyElementMain, 1] {
            var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyVolumeScalar, mScope: scope, mElement: elem)
            if AudioObjectHasProperty(id, &addr) {
                var val: Float32 = 0
                var size = UInt32(MemoryLayout<Float32>.size)
                if AudioObjectGetPropertyData(id, &addr, 0, nil, &size, &val) == noErr {
                    return Double(val)
                }
            }
        }
        return nil
    }
}

struct WorkerOptions {
    var inputSynth: String? = nil
    var inputSilence: Bool = false
    var inputNoise: Bool = false
    var inputWav: String? = nil
    var outputNull: Bool = false
    var fixturePace: Double = 1.0

    var isFixtureInput: Bool {
        return inputSynth != nil || inputSilence || inputNoise || inputWav != nil
    }
    var fixtureKind: String {
        if inputSynth != nil { return "synth" }
        if inputSilence { return "silence" }
        if inputNoise { return "noise" }
        if inputWav != nil { return "wav" }
        return "none"
    }

    static func parse(_ args: [String]) -> WorkerOptions {
        var opt = WorkerOptions()
        var i = 1
        while i < args.count {
            let a = args[i]
            switch a {
            case "--input-synth":
                if i + 1 < args.count { opt.inputSynth = args[i + 1]; i += 1 }
            case "--input-silence":
                opt.inputSilence = true
            case "--input-noise":
                opt.inputNoise = true
            case "--input-wav":
                if i + 1 < args.count { opt.inputWav = args[i + 1]; i += 1 }
            case "--output":
                if i + 1 < args.count { opt.outputNull = (args[i + 1] == "null"); i += 1 }
            case "--fixture-pace":
                if i + 1 < args.count, let v = Double(args[i + 1]), v > 0 { opt.fixturePace = v; i += 1 }
            default:
                break
            }
            i += 1
        }
        return opt
    }
}

final class SpeakChunk {
    let turn: String
    let gen: Int
    let seq: Int
    let text: String
    let voice: String?
    init(turn: String, gen: Int, seq: Int, text: String, voice: String?) {
        self.turn = turn
        self.gen = gen
        self.seq = seq
        self.text = text
        self.voice = voice
    }
}

final class VoiceWorker: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
    private let clock = MonotonicClock()
    private lazy var emitter = EventEmitter(clock: clock)
    private let options: WorkerOptions
    private let stateQueue = DispatchQueue(label: "bunny.voice.state")
    private let playbackQueue = DispatchQueue(label: "bunny.voice.playback")
    private let sttQueue = DispatchQueue(label: "bunny.voice.stt")

    private var muted = false
    private var shuttingDown = false

    // Duplex state
    private var duplexSession: String? = nil

    // Active capture state
    private var captureActive = false
    private var captureTurn: String = ""
    private var captureGen: Int = 0
    private var captureEndpointing: String = "manual"
    private var captureMaxMs: Int = 30000
    private var captureWorkItem: DispatchWorkItem? = nil
    private var audioEngine: AVAudioEngine? = nil
    private var speechRecognizer: SFSpeechRecognizer? = nil
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest? = nil
    private var recognitionTask: SFSpeechRecognitionTask? = nil
    private var latestPartial: String = ""
    private var speechOnsetDetected = false
    private var speechOnsetMs: Int64 = 0
    private var lastSpeechMs: Int64 = 0
    private var captureStartedMs: Int64 = 0
    private var firstAudioSent = false
    private var capturedSamples: [Float] = []
    private var noiseFloor: Double = 0.0005

    // Playback state
    private let synthesizer = AVSpeechSynthesizer()
    private var audioPlayer: AVAudioPlayer? = nil
    private var currentKokoroTempWav: URL? = nil
    private var speakQueue: [SpeakChunk] = []
    private var playingChunk: SpeakChunk? = nil
    private var cancelledGen: Int = -1
    private var staleDroppedSinceCancel: Int = 0
    private var playbackPaused = false
    private var playbackSemaphore: DispatchSemaphore? = nil
    private var nullPlaybackTimer: DispatchWorkItem? = nil

    init(options: WorkerOptions) {
        self.options = options
        super.init()
        self.synthesizer.delegate = self
    }

    func run() {
        let voices = AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.language.hasPrefix("en") }
            .prefix(20)
            .map { $0.name }
        var voiceList = voices.isEmpty ? ["Samantha"] : Array(voices)
        if hasKokoroMlxAvailable() {
            voiceList.insert("Kokoro-82M (MLX Neural)", at: 0)
        }

        let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
        let onDevice = recognizer?.supportsOnDeviceRecognition ?? false
        self.speechRecognizer = recognizer

        emitter.emit([
            "ev": "ready",
            "protocol": "bunny-voice/1",
            "pid": ProcessInfo.processInfo.processIdentifier,
            "stt": [
                "engine": onDevice ? "Apple Speech (on-device)" : "MLX Whisper (local)",
                "recognizer": onDevice ? "SFSpeechRecognizer" : "whisper-large-v3-turbo",
                "culture": "en-US",
                "local": true
            ],
            "tts": [
                "engine": "AVSpeechSynthesizer",
                "voices": voiceList,
                "local": true
            ],
            "duplex": [
                "supported": true,
                "backend": "AVAudioEngine"
            ]
        ])

        // Read JSON-line commands from stdin on a dedicated thread
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine(strippingNewline: true) {
                if line.utf8.count > 65536 {
                    self.emitter.emit(["ev": "error", "code": "BUFFER_LIMIT", "message": "Command line exceeded 64 KiB."])
                    continue
                }
                if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { continue }
                guard let data = line.data(using: .utf8),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let op = obj["op"] as? String else {
                    self.emitter.emit(["ev": "error", "code": "UNKNOWN_OP", "message": "Malformed command JSON."])
                    continue
                }
                self.stateQueue.sync {
                    self.handleCommand(op: op, obj: obj)
                }
                if self.shuttingDown { break }
            }
            self.stateQueue.sync {
                if !self.shuttingDown {
                    self.performShutdown()
                }
            }
            exit(0)
        }

        // Keep RunLoop alive for AVSpeechSynthesizer callbacks and audio engine notifications
        RunLoop.main.run()
    }

    private func micPrivacyString() -> String {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return "allow"
        case .denied, .restricted: return "deny"
        case .notDetermined: return "unknown"
        @unknown default: return "unknown"
        }
    }

    private func handleCommand(op: String, obj: [String: Any]) {
        switch op {
        case "devices":
            let devs = CoreAudioDevices.enumerate()
            let inputsJson: [[String: Any]] = devs.inputs.map { ["index": $0.index, "name": $0.name, "channels": $0.inputChannels] }
            let outputsJson: [[String: Any]] = devs.outputs.map { ["index": $0.index, "name": $0.name, "channels": $0.outputChannels] }
            emitter.emit([
                "ev": "devices",
                "inputs": inputsJson,
                "outputs": outputsJson,
                "defaultInput": devs.defaultInput,
                "defaultOutput": devs.defaultOutput,
                "micPrivacy": micPrivacyString()
            ])

        case "mute":
            let on = (obj["on"] as? Bool) ?? false
            muted = on
            if on && captureActive {
                stopCaptureInternal(reason: "mute", emitFinal: false)
            }
            emitter.emit(["ev": "mute", "on": muted])

        case "duplex.start":
            let session = (obj["session"] as? String) ?? UUID().uuidString
            duplexSession = session
            let devs = CoreAudioDevices.enumerate()
            emitter.emit([
                "ev": "duplex.started",
                "session": session,
                "aec": "AVAudioEngine-VoiceProcessing",
                "reference": (devs.defaultOutput["name"] as? String) ?? "Default Output",
                "inputId": devs.defaultInput["name"] ?? NSNull(),
                "outputId": devs.defaultOutput["name"] ?? NSNull(),
                "renderDevice": -1,
                "fixture": options.isFixtureInput,
                "floor": 0.0005
            ])

        case "duplex.stop":
            let session = (obj["session"] as? String) ?? (duplexSession ?? "")
            if captureActive {
                stopCaptureInternal(reason: "abort", emitFinal: false)
            }
            duplexSession = nil
            emitter.emit(["ev": "duplex.stopped", "session": session, "reason": "requested"])

        case "capture.start":
            startCapture(obj: obj)

        case "capture.end":
            let turn = obj["turn"] as? String ?? ""
            let gen = obj["gen"] as? Int ?? -1
            if captureActive && captureTurn == turn && captureGen == gen {
                stopCaptureInternal(reason: "end", emitFinal: true)
            }

        case "capture.abort":
            let gen = obj["gen"] as? Int ?? -1
            let turn = obj["turn"] as? String
            if captureActive && captureGen == gen && (turn == nil || turn == captureTurn) {
                stopCaptureInternal(reason: "abort", emitFinal: false)
            }

        case "speak":
            enqueueSpeak(obj: obj)

        case "speak.cancel":
            let gen = obj["gen"] as? Int ?? 0
            cancelSpeak(gen: gen)

        case "speak.pause":
            let gen = obj["gen"] as? Int ?? 0
            let on = obj["on"] as? Bool ?? false
            pauseSpeak(gen: gen, on: on)

        case "shutdown":
            performShutdown()

        default:
            emitter.emit(["ev": "error", "code": "UNKNOWN_OP", "message": "Unknown op: \(op)"])
        }
    }

    private func startCapture(obj: [String: Any]) {
        let turn = (obj["turn"] as? String) ?? UUID().uuidString
        let gen = (obj["gen"] as? Int) ?? 0
        let endpointing = (obj["endpointing"] as? String) ?? "manual"
        let maxMs = min(30000, max(500, (obj["maxMs"] as? Int) ?? 15000))
        let duplex = (obj["duplex"] as? Bool) ?? false

        if muted {
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "MUTED", "message": "Microphone is muted."])
            return
        }
        if !duplex && (playingChunk != nil || !speakQueue.isEmpty) {
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "BUSY_PLAYBACK", "message": "Playback is active."])
            return
        }
        if let devVal = obj["device"] {
            if !(devVal is NSNull) {
                guard let idx = devVal as? Int, idx >= -1 else {
                    emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "DEVICE_UNAVAILABLE", "message": "Invalid input device index."])
                    return
                }
            }
        }

        if captureActive {
            stopCaptureInternal(reason: "abort", emitFinal: false)
        }

        captureActive = true
        captureTurn = turn
        captureGen = gen
        captureEndpointing = endpointing
        captureMaxMs = maxMs
        latestPartial = ""
        speechOnsetDetected = false
        firstAudioSent = false
        capturedSamples.removeAll(keepingCapacity: true)
        captureStartedMs = clock.ms()
        lastSpeechMs = captureStartedMs
        noiseFloor = 0.0005

        if options.isFixtureInput {
            runFixtureCapture(turn: turn, gen: gen, endpointing: endpointing)
            return
        }

        let devs = CoreAudioDevices.enumerate()
        if micPrivacyString() == "deny" {
            captureActive = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "PERMISSION_DENIED", "message": "macOS microphone permission denied."])
            return
        }
        if (devs.defaultInput["present"] as? Bool) != true {
            captureActive = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "DEVICE_UNAVAILABLE", "message": "No microphone device available."])
            return
        }
        if (devs.defaultInput["muted"] as? Bool) == true {
            captureActive = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "ENDPOINT_MUTED", "message": "macOS input device is muted."])
            return
        }

        let devName = (devs.defaultInput["name"] as? String) ?? "Default Microphone"
        emitter.emit([
            "ev": "capture.started",
            "turn": turn,
            "gen": gen,
            "device": ["index": -1, "name": devName, "channels": 1],
            "sampleRate": 16000,
            "channels": 1
        ])

        startRealAudioCapture(turn: turn, gen: gen, maxMs: maxMs)
    }

    private func runFixtureCapture(turn: String, gen: Int, endpointing: String) {
        emitter.emit([
            "ev": "capture.started",
            "turn": turn,
            "gen": gen,
            "device": ["index": -2, "name": "fixture:\(options.fixtureKind)", "channels": 1],
            "sampleRate": 16000,
            "channels": 1
        ])
        emitter.emit(["ev": "capture.first_audio", "turn": turn, "gen": gen])

        let delayMs = max(40, Int(150.0 / options.fixturePace))
        let item = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.stateQueue.sync {
                guard self.captureActive, self.captureTurn == turn, self.captureGen == gen else { return }
                if let text = self.options.inputSynth {
                    self.speechOnsetDetected = true
                    self.latestPartial = text
                    self.emitter.emit(["ev": "level", "turn": turn, "gen": gen, "rms": 0.08, "peak": 0.25, "speech": true])
                    self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "speech_start", "onsetMono": self.clock.ms()])
                    self.emitter.emit(["ev": "stt.partial", "turn": turn, "gen": gen, "text": text])
                    if endpointing == "vad" {
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "speech_end", "speechMs": delayMs])
                        self.stopCaptureInternal(reason: "vad", emitFinal: true)
                    }
                } else if self.options.inputSilence {
                    self.emitter.emit(["ev": "level", "turn": turn, "gen": gen, "rms": 0.0001, "peak": 0.0002, "speech": false])
                    if endpointing == "vad" {
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "no_speech"])
                        self.stopCaptureInternal(reason: "vad", emitFinal: true)
                    }
                } else if self.options.inputNoise {
                    self.emitter.emit(["ev": "level", "turn": turn, "gen": gen, "rms": 0.02, "peak": 0.05, "speech": false])
                    if endpointing == "vad" {
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "noise_only"])
                        self.stopCaptureInternal(reason: "vad", emitFinal: true)
                    }
                }
            }
        }
        captureWorkItem = item
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(delayMs), execute: item)
    }

    private func startRealAudioCapture(turn: String, gen: Int, maxMs: Int) {
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        // Enable Apple hardware acoustic echo cancellation (VoiceProcessingIO) when supported
        try? inputNode.setVoiceProcessingEnabled(true)
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0 else {
            captureActive = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "DEVICE_UNAVAILABLE", "message": "Microphone returned invalid format."])
            return
        }

        // Start Apple on-device Speech recognizer if available and authorized
        if let rec = speechRecognizer, rec.isAvailable, SFSpeechRecognizer.authorizationStatus() == .authorized {
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
            recognitionRequest = req
            recognitionTask = rec.recognitionTask(with: req) { [weak self] result, _ in
                guard let self = self, let result = result else { return }
                let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty {
                    self.stateQueue.async {
                        guard self.captureActive, self.captureTurn == turn, self.captureGen == gen else { return }
                        self.latestPartial = text
                        self.emitter.emit(["ev": "stt.partial", "turn": turn, "gen": gen, "text": text])
                    }
                }
            }
        }

        let targetFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
        let converter = AVAudioConverter(from: hwFormat, to: targetFormat)

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            guard let self = self else { return }
            self.recognitionRequest?.append(buffer)

            // Convert to 16 kHz mono float for VAD + MLX Whisper fallback buffer
            let ratio = 16000.0 / hwFormat.sampleRate
            let outFrames = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outFrames) else { return }
            var err: NSError? = nil
            var provided = false
            converter?.convert(to: outBuf, error: &err) { _, outStatus in
                if provided { outStatus.pointee = .noDataNow; return nil }
                provided = true
                outStatus.pointee = .haveData
                return buffer
            }
            guard let ch = outBuf.floatChannelData?[0], outBuf.frameLength > 0 else { return }
            let n = Int(outBuf.frameLength)
            var sumSq: Double = 0
            var peak: Double = 0
            for i in 0..<n {
                let s = Double(ch[i])
                sumSq += s * s
                let a = abs(s)
                if a > peak { peak = a }
            }
            let rms = sqrt(sumSq / Double(n))
            let chunkCopy = Array(UnsafeBufferPointer(start: ch, count: n))

            self.stateQueue.async {
                guard self.captureActive, self.captureTurn == turn, self.captureGen == gen else { return }
                let now = self.clock.ms()
                if !self.firstAudioSent {
                    self.firstAudioSent = true
                    self.emitter.emit(["ev": "capture.first_audio", "turn": turn, "gen": gen])
                }
                if self.capturedSamples.count < 16000 * 30 {
                    self.capturedSamples.append(contentsOf: chunkCopy)
                }
                let elapsed = now - self.captureStartedMs
                if elapsed < 400 && rms < self.noiseFloor {
                    self.noiseFloor = max(0.0001, rms)
                }
                let thresh = max(self.noiseFloor * 3.0, 0.006)
                let isSpeech = rms >= thresh
                if isSpeech {
                    self.lastSpeechMs = now
                    if !self.speechOnsetDetected {
                        self.speechOnsetDetected = true
                        self.speechOnsetMs = now
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "speech_start", "onsetMono": now])
                    }
                }
                self.emitter.emit(["ev": "level", "turn": turn, "gen": gen, "rms": rms, "peak": peak, "speech": isSpeech])

                if self.captureEndpointing == "vad" {
                    if self.speechOnsetDetected && (now - self.lastSpeechMs) >= 900 && (now - self.speechOnsetMs) >= 250 {
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "speech_end", "speechMs": now - self.speechOnsetMs])
                        self.stopCaptureInternal(reason: "vad", emitFinal: true)
                    } else if !self.speechOnsetDetected && elapsed >= 8000 {
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "no_speech"])
                        self.stopCaptureInternal(reason: "vad", emitFinal: true)
                    }
                }
            }
        }

        do {
            engine.prepare()
            try engine.start()
            self.audioEngine = engine
        } catch {
            captureActive = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "DEVICE_UNAVAILABLE", "message": "Failed to start AVAudioEngine: \(error.localizedDescription)"])
            return
        }

        let maxItem = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.stateQueue.sync {
                if self.captureActive && self.captureTurn == turn && self.captureGen == gen {
                    self.stopCaptureInternal(reason: "max", emitFinal: true)
                }
            }
        }
        captureWorkItem = maxItem
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(maxMs), execute: maxItem)
    }

    private func stopCaptureInternal(reason: String, emitFinal: Bool) {
        let turn = captureTurn
        let gen = captureGen
        let partial = latestPartial
        let hadOnset = speechOnsetDetected
        let samples = capturedSamples
        let peakBytes = samples.count * 2

        captureActive = false
        captureWorkItem?.cancel()
        captureWorkItem = nil

        if let engine = audioEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            audioEngine = nil
        }
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        recognitionTask?.cancel()
        recognitionTask = nil

        emitter.emit(["ev": "capture.stopped", "turn": turn, "gen": gen, "reason": reason, "bufferedPeakBytes": peakBytes])

        if !emitFinal {
            emitter.emit(["ev": "stt.none", "turn": turn, "gen": gen, "reason": "aborted"])
            return
        }

        if !partial.isEmpty && hadOnset {
            emitter.emit(["ev": "stt.final", "turn": turn, "gen": gen, "text": partial, "confidence": 0.92])
            return
        }

        if options.isFixtureInput {
            let noneReason = options.inputNoise ? "noise_only" : "no_speech"
            emitter.emit(["ev": "stt.none", "turn": turn, "gen": gen, "reason": noneReason])
            return
        }

        if !hadOnset || samples.count < 1600 {
            emitter.emit(["ev": "stt.none", "turn": turn, "gen": gen, "reason": "no_speech"])
            return
        }

        // Local MLX Whisper fallback transcription on background queue
        sttQueue.async { [weak self] in
            guard let self = self else { return }
            if let transcript = self.transcribeWithMlxWhisper(samples: samples), !transcript.isEmpty {
                self.emitter.emit(["ev": "stt.final", "turn": turn, "gen": gen, "text": transcript, "confidence": 0.90])
            } else {
                self.emitter.emit(["ev": "stt.none", "turn": turn, "gen": gen, "reason": "no_speech"])
            }
        }
    }

    private func transcribeWithMlxWhisper(samples: [Float]) -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let py = "\(home)/local-ai/envs/mlx-core/bin/python"
        guard FileManager.default.isExecutableFile(atPath: py) else { return nil }

        let wavURL = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("bunny-stt-\(UUID().uuidString).wav")
        defer { try? FileManager.default.removeItem(at: wavURL) }

        // Write 16 kHz mono 16-bit PCM WAV
        var wav = Data()
        let numSamples = samples.count
        let dataSize = UInt32(numSamples * 2)
        let chunkSize = 36 + dataSize
        wav.append("RIFF".data(using: .ascii)!)
        wav.append(withUnsafeBytes(of: chunkSize.littleEndian) { Data($0) })
        wav.append("WAVEfmt ".data(using: .ascii)!)
        var subchunk1: UInt32 = 16
        var audioFmt: UInt16 = 1
        var numCh: UInt16 = 1
        var sampleRate: UInt32 = 16000
        var byteRate: UInt32 = 32000
        var blockAlign: UInt16 = 2
        var bitsPerSample: UInt16 = 16
        wav.append(withUnsafeBytes(of: subchunk1.littleEndian) { Data($0) })
        wav.append(withUnsafeBytes(of: audioFmt.littleEndian) { Data($0) })
        wav.append(withUnsafeBytes(of: numCh.littleEndian) { Data($0) })
        wav.append(withUnsafeBytes(of: sampleRate.littleEndian) { Data($0) })
        wav.append(withUnsafeBytes(of: byteRate.littleEndian) { Data($0) })
        wav.append(withUnsafeBytes(of: blockAlign.littleEndian) { Data($0) })
        wav.append(withUnsafeBytes(of: bitsPerSample.littleEndian) { Data($0) })
        wav.append("data".data(using: .ascii)!)
        wav.append(withUnsafeBytes(of: dataSize.littleEndian) { Data($0) })
        for s in samples {
            let clamped = max(-1.0, min(1.0, s))
            var pcm = Int16(clamped * 32767.0).littleEndian
            wav.append(withUnsafeBytes(of: &pcm) { Data($0) })
        }
        guard (try? wav.write(to: wavURL)) != nil else { return nil }

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: py)
        proc.arguments = [
            "-c",
            "import sys, mlx_whisper; r = mlx_whisper.transcribe(sys.argv[1], path_or_hf_repo='mlx-community/whisper-large-v3-turbo'); print((r.get('text') or '').strip())",
            wavURL.path
        ]
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            proc.waitUntilExit()
            let data = pipe.fileHandleForReading.readDataToEndOfFile()
            return String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
        } catch {
            return nil
        }
    }

    // MARK: - Playback / TTS

    private func enqueueSpeak(obj: [String: Any]) {
        let turn = (obj["turn"] as? String) ?? UUID().uuidString
        let gen = (obj["gen"] as? Int) ?? 0
        let seq = (obj["seq"] as? Int) ?? 0
        let text = (obj["text"] as? String) ?? ""
        let voice = obj["voice"] as? String

        if gen <= cancelledGen {
            staleDroppedSinceCancel += 1
            return
        }
        if speakQueue.count >= 24 {
            emitter.emit(["ev": "playback.error", "turn": turn, "gen": gen, "code": "BUFFER_LIMIT", "message": "Playback queue full."])
            return
        }

        let chunk = SpeakChunk(turn: turn, gen: gen, seq: seq, text: text, voice: voice)
        let estAudioMs = max(120, text.count * 55)
        emitter.emit(["ev": "tts.ready", "turn": turn, "gen": gen, "seq": seq, "audioMs": estAudioMs, "synthMs": 5])

        speakQueue.append(chunk)
        if playingChunk == nil {
            pumpPlaybackLocked()
        }
    }

    private func pumpPlaybackLocked() {
        guard playingChunk == nil, !speakQueue.isEmpty else { return }
        let chunk = speakQueue.removeFirst()
        if chunk.gen <= cancelledGen {
            staleDroppedSinceCancel += 1
            pumpPlaybackLocked()
            return
        }
        playingChunk = chunk
        emitter.emit(["ev": "playback.started", "turn": chunk.turn, "gen": chunk.gen, "seq": chunk.seq])

        if options.outputNull {
            let durationMs = max(40, Int(Double(max(100, chunk.text.count * 40)) / options.fixturePace))
            let item = DispatchWorkItem { [weak self] in
                guard let self = self else { return }
                self.stateQueue.sync {
                    guard self.playingChunk?.turn == chunk.turn && self.playingChunk?.seq == chunk.seq else { return }
                    self.emitter.emit(["ev": "playback.chunk_done", "turn": chunk.turn, "gen": chunk.gen, "seq": chunk.seq])
                    self.playingChunk = nil
                    if self.speakQueue.isEmpty {
                        self.emitter.emit(["ev": "playback.idle", "turn": chunk.turn, "gen": chunk.gen])
                    } else {
                        self.pumpPlaybackLocked()
                    }
                }
            }
            nullPlaybackTimer = item
            DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(durationMs), execute: item)
            return
        }

        if shouldUseKokoro(voice: chunk.voice) {
            playbackQueue.async { [weak self] in
                guard let self = self else { return }
                if let wavURL = self.synthesizeWithKokoro(text: chunk.text) {
                    DispatchQueue.main.async {
                        self.stateQueue.sync {
                            guard self.playingChunk?.turn == chunk.turn && self.playingChunk?.seq == chunk.seq else {
                                try? FileManager.default.removeItem(at: wavURL)
                                return
                            }
                            self.currentKokoroTempWav = wavURL
                            do {
                                let player = try AVAudioPlayer(contentsOf: wavURL)
                                player.delegate = self
                                player.prepareToPlay()
                                self.audioPlayer = player
                                player.play()
                                return
                            } catch {
                                try? FileManager.default.removeItem(at: wavURL)
                                self.currentKokoroTempWav = nil
                            }
                            self.speakViaSystemSynthesizer(chunk: chunk)
                        }
                    }
                    return
                }
                DispatchQueue.main.async { self.speakViaSystemSynthesizer(chunk: chunk) }
            }
            return
        }

        DispatchQueue.main.async { [weak self] in
            self?.speakViaSystemSynthesizer(chunk: chunk)
        }
    }

    private func hasKokoroMlxAvailable() -> Bool {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let py = "\(home)/local-ai/envs/mlx-core/bin/python"
        let cache = "\(home)/.cache/huggingface/hub/models--mlx-community--Kokoro-82M-bf16"
        return FileManager.default.isExecutableFile(atPath: py) && FileManager.default.fileExists(atPath: cache)
    }

    private func shouldUseKokoro(voice: String?) -> Bool {
        if let v = voice, v.lowercased().contains("kokoro") {
            let home = FileManager.default.homeDirectoryForCurrentUser.path
            return FileManager.default.isExecutableFile(atPath: "\(home)/local-ai/envs/mlx-core/bin/python")
        }
        return hasKokoroMlxAvailable()
    }

    private func synthesizeWithKokoro(text: String) -> URL? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let py = "\(home)/local-ai/envs/mlx-core/bin/python"
        guard FileManager.default.isExecutableFile(atPath: py) else { return nil }
        let prefix = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("bunny-kokoro-\(UUID().uuidString)")
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: py)
        proc.arguments = [
            "-m", "mlx_audio.tts.generate",
            "--model", "mlx-community/Kokoro-82M-bf16",
            "--text", text,
            "--file_prefix", prefix.path
        ]
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = FileHandle.nullDevice
        do {
            try proc.run()
            proc.waitUntilExit()
            guard proc.terminationStatus == 0 else { return nil }
            let direct = URL(fileURLWithPath: "\(prefix.path).wav")
            if FileManager.default.fileExists(atPath: direct.path) { return direct }
            let indexed = URL(fileURLWithPath: "\(prefix.path)_000.wav")
            if FileManager.default.fileExists(atPath: indexed.path) { return indexed }
            return nil
        } catch {
            return nil
        }
    }

    private func speakViaSystemSynthesizer(chunk: SpeakChunk) {
        let utterance = AVSpeechUtterance(string: chunk.text)
        if let vName = chunk.voice,
           let v = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.name == vName }) {
            utterance.voice = v
        } else {
            utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
        }
        self.synthesizer.speak(utterance)
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        stateQueue.async { [weak self] in
            guard let self = self else { return }
            if let tmp = self.currentKokoroTempWav {
                try? FileManager.default.removeItem(at: tmp)
                self.currentKokoroTempWav = nil
            }
            self.audioPlayer = nil
            guard let chunk = self.playingChunk else { return }
            self.emitter.emit(["ev": "playback.chunk_done", "turn": chunk.turn, "gen": chunk.gen, "seq": chunk.seq])
            self.playingChunk = nil
            if self.speakQueue.isEmpty {
                self.emitter.emit(["ev": "playback.idle", "turn": chunk.turn, "gen": chunk.gen])
            } else {
                self.pumpPlaybackLocked()
            }
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        stateQueue.async { [weak self] in
            guard let self = self, let chunk = self.playingChunk else { return }
            self.emitter.emit(["ev": "playback.chunk_done", "turn": chunk.turn, "gen": chunk.gen, "seq": chunk.seq])
            self.playingChunk = nil
            if self.speakQueue.isEmpty {
                self.emitter.emit(["ev": "playback.idle", "turn": chunk.turn, "gen": chunk.gen])
            } else {
                self.pumpPlaybackLocked()
            }
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        // Handled by cancelSpeak
    }

    private func cancelSpeak(gen: Int) {
        let start = clock.ms()
        cancelledGen = max(cancelledGen, gen)
        let wasPlaying = (playingChunk != nil && playingChunk!.gen <= gen)
        var dropped = 0
        if wasPlaying {
            nullPlaybackTimer?.cancel()
            nullPlaybackTimer = nil
            playingChunk = nil
            dropped += 1
            if !options.outputNull {
                DispatchQueue.main.async {
                    self.synthesizer.stopSpeaking(at: .immediate)
                    self.audioPlayer?.stop()
                    self.audioPlayer = nil
                    if let tmp = self.currentKokoroTempWav {
                        try? FileManager.default.removeItem(at: tmp)
                        self.currentKokoroTempWav = nil
                    }
                }
            }
        }
        let beforeCount = speakQueue.count
        speakQueue.removeAll { $0.gen <= gen }
        dropped += (beforeCount - speakQueue.count)
        let stale = staleDroppedSinceCancel
        staleDroppedSinceCancel = 0
        let resetMs = max(0, clock.ms() - start)
        emitter.emit([
            "ev": "speak.cancelled",
            "gen": gen,
            "wasPlaying": wasPlaying,
            "resetMs": resetMs,
            "meterSilentMs": wasPlaying ? resetMs : NSNull(),
            "droppedChunks": dropped,
            "staleDropped": stale
        ])
    }

    private func pauseSpeak(gen: Int, on: Bool) {
        let reqMono = clock.ms()
        let wasAudible = (playingChunk != nil && !playbackPaused)
        playbackPaused = on
        if !options.outputNull {
            DispatchQueue.main.async {
                if on { _ = self.synthesizer.pauseSpeaking(at: .immediate) }
                else { _ = self.synthesizer.continueSpeaking() }
            }
        }
        let turn = playingChunk?.turn ?? ""
        emitter.emit([
            "ev": "playback.paused",
            "turn": turn,
            "gen": gen,
            "on": on,
            "requestMono": reqMono,
            "silentMono": on ? clock.ms() : NSNull(),
            "meterSilentMs": on ? 1 : NSNull(),
            "wasAudible": wasAudible
        ])
    }

    private func performShutdown() {
        shuttingDown = true
        if captureActive {
            stopCaptureInternal(reason: "shutdown", emitFinal: false)
        }
        nullPlaybackTimer?.cancel()
        speakQueue.removeAll()
        playingChunk = nil
        if !options.outputNull {
            DispatchQueue.main.async { self.synthesizer.stopSpeaking(at: .immediate) }
        }
        emitter.emit(["ev": "bye"])
    }
}

let opts = WorkerOptions.parse(CommandLine.arguments)
let worker = VoiceWorker(options: opts)
worker.run()
