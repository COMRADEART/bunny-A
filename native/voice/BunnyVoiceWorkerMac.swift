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

    static func defaultOutputLatencyMs() -> Int {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var devId: AudioDeviceID = 0
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devId) == noErr, devId != 0 else {
            return 15
        }

        var sampleRate: Float64 = 48000.0
        var srAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyNominalSampleRate,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var srSize = UInt32(MemoryLayout<Float64>.size)
        _ = AudioObjectGetPropertyData(devId, &srAddr, 0, nil, &srSize, &sampleRate)
        if sampleRate <= 0 { sampleRate = 48000.0 }

        func readUInt32Prop(_ selector: AudioObjectPropertySelector) -> UInt32 {
            var pAddr = AudioObjectPropertyAddress(
                mSelector: selector,
                mScope: kAudioDevicePropertyScopeOutput,
                mElement: kAudioObjectPropertyElementMain
            )
            guard AudioObjectHasProperty(devId, &pAddr) else { return 0 }
            var val: UInt32 = 0
            var pSize = UInt32(MemoryLayout<UInt32>.size)
            return AudioObjectGetPropertyData(devId, &pAddr, 0, nil, &pSize, &val) == noErr ? val : 0
        }

        let latency = readUInt32Prop(kAudioDevicePropertyLatency)
        let safety = readUInt32Prop(kAudioDevicePropertySafetyOffset)
        let bufSize = readUInt32Prop(kAudioDevicePropertyBufferFrameSize)
        let totalFrames = Double(latency + safety + bufSize)
        let ms = Int(ceil((totalFrames * 1000.0) / sampleRate))
        return min(120, max(5, ms))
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
    private let meterQueue = DispatchQueue(label: "bunny.voice.meter")
    private let sttQueue = DispatchQueue(label: "bunny.voice.stt")

    private var muted = false
    private var shuttingDown = false

    // Duplex state
    private var duplexSession: String? = nil
    private var duplexNoiseFloor: Double = 0.0005
    private var engineConfigObserver: NSObjectProtocol? = nil

    // Active capture state
    private var captureActive = false
    private var captureDuplex = false
    private var captureTurn: String = ""
    private var captureGen: Int = 0
    private var captureEndpointing: String = "manual"
    private var captureMaxMs: Int = 30000
    private var captureWorkItem: DispatchWorkItem? = nil
    private var audioEngine: AVAudioEngine? = nil
    private var speechRecognizer: SFSpeechRecognizer? = nil
    private let recognitionLock = NSLock()
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest? = nil
    private var activeCaptureSeq: Int = 0
    private var currentCaptureSeq: Int = 0
    private var captureSeqCounter: Int = 0
    private var recognitionTask: SFSpeechRecognitionTask? = nil
    private var latestPartial: String = ""
    private var speechOnsetDetected = false
    private var speechOnsetMs: Int64 = 0
    private var lastSpeechMs: Int64 = 0
    private var captureStartedMs: Int64 = 0
    private var accumulatedSpeechSamples: Int = 0
    private var firstAudioSent = false
    private var capturedSamples: [Float] = []
    private var noiseFloor: Double = 0.0005

    // Playback state
    private let synthesizer = AVSpeechSynthesizer()
    private var audioPlayer: AVAudioPlayer? = nil
    private var activeUtterance: AVSpeechUtterance? = nil
    private var synthPausedFlag: Bool = false
    private var currentKokoroTempWav: URL? = nil
    private var speakQueue: [SpeakChunk] = []
    private var playingChunk: SpeakChunk? = nil
    private var pendingSystemChunk: SpeakChunk? = nil
    private var cancelledGen: Int = -1
    private var staleDroppedSinceCancel: Int = 0
    private var playbackPaused = false
    private var pausedGen: Int = -1
    private let pauseLock = NSLock()
    private var pauseEpoch: Int = 0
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
            if on {
                if captureActive {
                    stopCaptureInternal(reason: "mute", emitFinal: false, teardownEngine: true)
                } else {
                    teardownAudioEngine()
                }
                if let session = duplexSession {
                    duplexSession = nil
                    emitter.emit(["ev": "duplex.stopped", "session": session, "reason": "mute"])
                }
            }
            emitter.emit(["ev": "mute", "on": muted])

        case "duplex.start":
            let session = (obj["session"] as? String) ?? UUID().uuidString
            if muted {
                emitter.emit(["ev": "duplex.error", "session": session, "code": "MUTED", "message": "Microphone is muted."])
                return
            }
            if captureActive {
                stopCaptureInternal(reason: "abort", emitFinal: false, teardownEngine: true)
            } else if duplexSession != nil {
                teardownAudioEngine()
            }
            let devs = CoreAudioDevices.enumerate()
            if !options.isFixtureInput {
                if micPrivacyString() == "deny" {
                    emitter.emit(["ev": "duplex.error", "session": session, "code": "PERMISSION_DENIED", "message": "macOS microphone permission denied."])
                    return
                }
                if (devs.defaultInput["present"] as? Bool) != true {
                    emitter.emit(["ev": "duplex.error", "session": session, "code": "DEVICE_UNAVAILABLE", "message": "No microphone device available."])
                    return
                }
                if (devs.defaultInput["muted"] as? Bool) == true {
                    emitter.emit(["ev": "duplex.error", "session": session, "code": "ENDPOINT_MUTED", "message": "macOS input device is muted."])
                    return
                }
            }
            duplexSession = session
            duplexNoiseFloor = 0.0005
            if !options.isFixtureInput {
                if let errMsg = ensureAudioEngineRunning() {
                    duplexSession = nil
                    teardownAudioEngine()
                    emitter.emit(["ev": "duplex.error", "session": session, "code": "DEVICE_UNAVAILABLE", "message": errMsg])
                    return
                }
            }
            emitter.emit([
                "ev": "duplex.started",
                "session": session,
                "aec": "AVAudioEngine-VoiceProcessing",
                "reference": (devs.defaultOutput["name"] as? String) ?? "Default Output",
                "inputId": devs.defaultInput["name"] ?? NSNull(),
                "outputId": devs.defaultOutput["name"] ?? NSNull(),
                "renderDevice": -1,
                "fixture": options.isFixtureInput,
                "floor": duplexNoiseFloor
            ])

        case "duplex.stop":
            let session = (obj["session"] as? String) ?? (duplexSession ?? "")
            duplexSession = nil
            if captureActive {
                stopCaptureInternal(reason: "abort", emitFinal: false, teardownEngine: true)
            } else {
                teardownAudioEngine()
            }
            emitter.emit(["ev": "duplex.stopped", "session": session, "reason": "stop"])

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
            stopCaptureInternal(reason: "abort", emitFinal: false, teardownEngine: false)
        }

        captureActive = true
        captureDuplex = duplex && (duplexSession != nil)
        captureTurn = turn
        captureGen = gen
        captureEndpointing = endpointing
        captureMaxMs = maxMs
        latestPartial = ""
        speechOnsetDetected = false
        speechOnsetMs = 0
        accumulatedSpeechSamples = 0
        firstAudioSent = false
        capturedSamples.removeAll(keepingCapacity: true)
        captureStartedMs = clock.ms()
        lastSpeechMs = captureStartedMs
        noiseFloor = captureDuplex ? duplexNoiseFloor : 0.0005

        if options.isFixtureInput {
            runFixtureCapture(turn: turn, gen: gen, endpointing: endpointing)
            return
        }

        let devs = CoreAudioDevices.enumerate()
        if micPrivacyString() == "deny" {
            captureActive = false
            captureDuplex = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "PERMISSION_DENIED", "message": "macOS microphone permission denied."])
            return
        }
        if (devs.defaultInput["present"] as? Bool) != true {
            captureActive = false
            captureDuplex = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "DEVICE_UNAVAILABLE", "message": "No microphone device available."])
            return
        }
        if (devs.defaultInput["muted"] as? Bool) == true {
            captureActive = false
            captureDuplex = false
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "ENDPOINT_MUTED", "message": "macOS input device is muted."])
            return
        }

        guard startRealAudioCapture(turn: turn, gen: gen, maxMs: maxMs) else {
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
                let outputActive = (self.playingChunk != nil && !self.playbackPaused)
                if let text = self.options.inputSynth {
                    self.speechOnsetDetected = true
                    self.latestPartial = text
                    var lv: [String: Any] = ["ev": "level", "turn": turn, "gen": gen, "rms": 0.08, "peak": 0.25, "speech": true, "speechMs": delayMs]
                    if self.captureDuplex { lv["floor"] = self.noiseFloor; lv["outputActive"] = outputActive }
                    self.emitter.emit(lv)
                    var vadStart: [String: Any] = ["ev": "vad", "turn": turn, "gen": gen, "state": "speech_start", "onsetMono": self.clock.ms()]
                    if self.captureDuplex { vadStart["outputActive"] = outputActive }
                    self.emitter.emit(vadStart)
                    self.emitter.emit(["ev": "stt.partial", "turn": turn, "gen": gen, "text": text])
                    if endpointing == "vad" {
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "speech_end", "speechMs": delayMs, "short": false])
                        self.stopCaptureInternal(reason: "vad", emitFinal: true)
                    }
                } else if self.options.inputSilence {
                    var lv: [String: Any] = ["ev": "level", "turn": turn, "gen": gen, "rms": 0.0001, "peak": 0.0002, "speech": false, "speechMs": 0]
                    if self.captureDuplex { lv["floor"] = self.noiseFloor; lv["outputActive"] = outputActive }
                    self.emitter.emit(lv)
                    if endpointing == "vad" {
                        self.emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "no_speech"])
                        self.stopCaptureInternal(reason: "vad", emitFinal: true)
                    }
                } else if self.options.inputNoise {
                    var lv: [String: Any] = ["ev": "level", "turn": turn, "gen": gen, "rms": 0.02, "peak": 0.05, "speech": false, "speechMs": 0]
                    if self.captureDuplex { lv["floor"] = self.noiseFloor; lv["outputActive"] = outputActive }
                    self.emitter.emit(lv)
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

    private func ensureAudioEngineRunning() -> String? {
        if let existing = audioEngine {
            if existing.isRunning {
                return nil
            }
            do {
                existing.prepare()
                try existing.start()
                return nil
            } catch {
                teardownAudioEngine()
            }
        }

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        // Enable Apple hardware acoustic echo cancellation (VoiceProcessingIO) when supported
        try? inputNode.setVoiceProcessingEnabled(true)
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0 else {
            return "Microphone returned invalid format."
        }

        guard let targetFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: hwFormat, to: targetFormat) else {
            return "Failed to initialize audio format converter."
        }

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            guard let self = self else { return }

            self.recognitionLock.lock()
            let req = self.recognitionRequest
            let tapSeq = self.activeCaptureSeq
            self.recognitionLock.unlock()

            if tapSeq != 0 {
                req?.append(buffer)
            }

            // Convert to 16 kHz mono float for VAD + MLX Whisper fallback buffer
            let ratio = 16000.0 / hwFormat.sampleRate
            let outFrames = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 16
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outFrames) else { return }
            var err: NSError? = nil
            var provided = false
            converter.convert(to: outBuf, error: &err) { _, outStatus in
                if provided { outStatus.pointee = .noDataNow; return nil }
                provided = true
                outStatus.pointee = .haveData
                return buffer
            }
            if err != nil {
                converter.reset()
                return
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
            let chunkCopy: [Float]? = (tapSeq != 0) ? Array(UnsafeBufferPointer(start: ch, count: n)) : nil

            self.stateQueue.async {
                if tapSeq == 0 || !self.captureActive || tapSeq != self.currentCaptureSeq {
                    if self.duplexSession != nil && self.playingChunk == nil {
                        self.duplexNoiseFloor = max(0.0002, min(0.005, self.duplexNoiseFloor * 0.95 + rms * 0.05))
                    }
                    return
                }
                self.processAudioFrameLocked(rms: rms, peak: peak, sampleCount: n, samples: chunkCopy ?? [])
            }
        }

        do {
            engine.prepare()
            try engine.start()
            self.audioEngine = engine
            self.engineConfigObserver = NotificationCenter.default.addObserver(
                forName: .AVAudioEngineConfigurationChange,
                object: engine,
                queue: nil
            ) { [weak self] _ in
                guard let self = self else { return }
                self.stateQueue.async {
                    guard self.audioEngine === engine, !self.shuttingDown else { return }
                    if !engine.isRunning {
                        // Rebuild on next capture or immediately if duplex/capture is active
                        self.teardownAudioEngine()
                        if self.duplexSession != nil || self.captureActive {
                            if let errMsg = self.ensureAudioEngineRunning() {
                                if self.captureActive {
                                    let t = self.captureTurn
                                    let g = self.captureGen
                                    self.stopCaptureInternal(reason: "error", emitFinal: false, teardownEngine: true)
                                    self.emitter.emit(["ev": "capture.error", "turn": t, "gen": g, "code": "DEVICE_LOST", "message": errMsg])
                                } else if let session = self.duplexSession {
                                    self.duplexSession = nil
                                    self.emitter.emit(["ev": "duplex.error", "session": session, "code": "DEVICE_LOST", "message": errMsg])
                                }
                            }
                        }
                    }
                }
            }
            return nil
        } catch {
            inputNode.removeTap(onBus: 0)
            engine.stop()
            return "Failed to start AVAudioEngine: \(error.localizedDescription)"
        }
    }

    private func teardownAudioEngine() {
        if let obs = engineConfigObserver {
            NotificationCenter.default.removeObserver(obs)
            engineConfigObserver = nil
        }
        if let engine = audioEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            audioEngine = nil
        }
    }

    private func processAudioFrameLocked(rms: Double, peak: Double, sampleCount n: Int, samples chunkCopy: [Float]) {
        let turn = captureTurn
        let gen = captureGen
        let now = clock.ms()
        if !firstAudioSent {
            firstAudioSent = true
            emitter.emit(["ev": "capture.first_audio", "turn": turn, "gen": gen])
        }
        if capturedSamples.count < 16000 * 30 {
            capturedSamples.append(contentsOf: chunkCopy)
        }
        let elapsed = now - captureStartedMs
        if !captureDuplex && elapsed < 400 && rms < noiseFloor {
            noiseFloor = max(0.0001, rms)
        }
        let outputActive = (playingChunk != nil && !playbackPaused)
        let thresh = max(noiseFloor * 3.0, 0.006)
        let isSpeech = rms >= thresh
        if isSpeech {
            accumulatedSpeechSamples += n
            lastSpeechMs = now
            if !speechOnsetDetected {
                speechOnsetDetected = true
                speechOnsetMs = now
                var vadEv: [String: Any] = ["ev": "vad", "turn": turn, "gen": gen, "state": "speech_start", "onsetMono": now]
                if captureDuplex {
                    vadEv["outputActive"] = outputActive
                }
                emitter.emit(vadEv)
            }
        } else if captureDuplex && !speechOnsetDetected && !outputActive {
            duplexNoiseFloor = max(0.0002, min(0.005, duplexNoiseFloor * 0.95 + rms * 0.05))
            noiseFloor = duplexNoiseFloor
        }

        let speechMs = (accumulatedSpeechSamples * 1000) / 16000
        var levelEv: [String: Any] = [
            "ev": "level",
            "turn": turn,
            "gen": gen,
            "rms": rms,
            "peak": peak,
            "speech": isSpeech,
            "speechMs": speechMs
        ]
        if captureDuplex {
            levelEv["floor"] = noiseFloor
            levelEv["outputActive"] = outputActive
        }
        emitter.emit(levelEv)

        if captureEndpointing == "vad" {
            if speechOnsetDetected && (now - lastSpeechMs) >= 900 && (speechMs >= 180 || (now - speechOnsetMs) >= 250) {
                if captureDuplex {
                    let isShort = speechMs < 180 && latestPartial.isEmpty
                    emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "speech_end", "speechMs": speechMs, "short": isShort])
                    stopCaptureInternal(reason: "vad", emitFinal: !isShort, shortBurst: isShort)
                } else {
                    emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "speech_end", "speechMs": speechMs])
                    stopCaptureInternal(reason: "vad", emitFinal: true)
                }
            } else if !speechOnsetDetected && elapsed >= 8000 {
                emitter.emit(["ev": "vad", "turn": turn, "gen": gen, "state": "no_speech"])
                stopCaptureInternal(reason: "vad", emitFinal: true)
            }
        }
    }

    private func startRealAudioCapture(turn: String, gen: Int, maxMs: Int) -> Bool {
        if let errMsg = ensureAudioEngineRunning() {
            captureActive = false
            captureDuplex = false
            teardownAudioEngine()
            emitter.emit(["ev": "capture.error", "turn": turn, "gen": gen, "code": "DEVICE_UNAVAILABLE", "message": errMsg])
            return false
        }

        captureSeqCounter += 1
        let mySeq = captureSeqCounter
        currentCaptureSeq = mySeq

        // Start a fresh per-turn Apple on-device Speech recognizer if available and authorized
        var newReq: SFSpeechAudioBufferRecognitionRequest? = nil
        if let rec = speechRecognizer, rec.isAvailable, SFSpeechRecognizer.authorizationStatus() == .authorized {
            let req = SFSpeechAudioBufferRecognitionRequest()
            req.shouldReportPartialResults = true
            if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
            newReq = req
            recognitionTask = rec.recognitionTask(with: req) { [weak self] result, _ in
                guard let self = self, let result = result else { return }
                let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty {
                    self.stateQueue.async {
                        guard self.captureActive, self.currentCaptureSeq == mySeq, self.captureTurn == turn, self.captureGen == gen else { return }
                        self.latestPartial = text
                        self.emitter.emit(["ev": "stt.partial", "turn": turn, "gen": gen, "text": text])
                    }
                }
            }
        }

        recognitionLock.lock()
        recognitionRequest = newReq
        activeCaptureSeq = mySeq
        recognitionLock.unlock()

        let maxItem = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.stateQueue.sync {
                if self.captureActive && self.currentCaptureSeq == mySeq && self.captureTurn == turn && self.captureGen == gen {
                    self.stopCaptureInternal(reason: "max", emitFinal: true)
                }
            }
        }
        captureWorkItem = maxItem
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(maxMs), execute: maxItem)
        return true
    }

    private func stopCaptureInternal(reason: String, emitFinal: Bool, shortBurst: Bool = false, teardownEngine: Bool = false) {
        let turn = captureTurn
        let gen = captureGen
        let partial = latestPartial
        let hadOnset = speechOnsetDetected
        let samples = capturedSamples
        let peakBytes = samples.count * 2

        captureActive = false
        captureDuplex = false
        captureWorkItem?.cancel()
        captureWorkItem = nil

        recognitionLock.lock()
        activeCaptureSeq = 0
        let req = recognitionRequest
        recognitionRequest = nil
        recognitionLock.unlock()

        req?.endAudio()
        recognitionTask?.cancel()
        recognitionTask = nil

        // Keep AVAudioEngine warm across turns in duplex mode; tear down only in half-duplex or on duplex.stop/mute/shutdown/error
        if teardownEngine || duplexSession == nil {
            teardownAudioEngine()
        }

        emitter.emit(["ev": "capture.stopped", "turn": turn, "gen": gen, "reason": reason, "bufferedPeakBytes": peakBytes])

        if shortBurst {
            emitter.emit(["ev": "stt.none", "turn": turn, "gen": gen, "reason": "too_short"])
            return
        }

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
                    self.stateQueue.async {
                        guard self.playingChunk?.turn == chunk.turn && self.playingChunk?.seq == chunk.seq && chunk.gen > self.cancelledGen else {
                            try? FileManager.default.removeItem(at: wavURL)
                            return
                        }
                        self.currentKokoroTempWav = wavURL
                        let startPaused = self.playbackPaused && (self.pausedGen < 0 || chunk.gen <= self.pausedGen)
                        DispatchQueue.main.async {
                            do {
                                let player = try AVAudioPlayer(contentsOf: wavURL)
                                player.delegate = self
                                player.isMeteringEnabled = true
                                player.prepareToPlay()
                                self.audioPlayer = player
                                if !startPaused {
                                    player.play()
                                }
                                return
                            } catch {
                                self.stateQueue.async {
                                    try? FileManager.default.removeItem(at: wavURL)
                                    if self.currentKokoroTempWav == wavURL { self.currentKokoroTempWav = nil }
                                    guard self.playingChunk?.turn == chunk.turn && self.playingChunk?.seq == chunk.seq && chunk.gen > self.cancelledGen else { return }
                                    self.startSystemSynthesizerLocked(chunk: chunk)
                                }
                            }
                        }
                    }
                    return
                }
                self.stateQueue.async {
                    guard self.playingChunk?.turn == chunk.turn && self.playingChunk?.seq == chunk.seq && chunk.gen > self.cancelledGen else { return }
                    self.startSystemSynthesizerLocked(chunk: chunk)
                }
            }
            return
        }

        startSystemSynthesizerLocked(chunk: chunk)
    }

    private func startSystemSynthesizerLocked(chunk: SpeakChunk) {
        let startPaused = playbackPaused && (pausedGen < 0 || chunk.gen <= pausedGen)
        if startPaused {
            pendingSystemChunk = chunk
            return
        }
        pendingSystemChunk = nil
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
        self.synthPausedFlag = false
        self.activeUtterance = utterance
        self.synthesizer.speak(utterance)
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        guard self.audioPlayer === player else { return }
        self.audioPlayer = nil
        stateQueue.async { [weak self] in
            guard let self = self else { return }
            if let tmp = self.currentKokoroTempWav {
                try? FileManager.default.removeItem(at: tmp)
                self.currentKokoroTempWav = nil
            }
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
        guard self.activeUtterance === utterance else { return }
        self.activeUtterance = nil
        self.synthPausedFlag = false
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

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didPause utterance: AVSpeechUtterance) {
        self.synthPausedFlag = true
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        if self.activeUtterance === utterance {
            self.activeUtterance = nil
        }
        self.synthPausedFlag = false
    }

    private func bumpPauseEpoch() -> Int {
        pauseLock.lock()
        pauseEpoch += 1
        let val = pauseEpoch
        pauseLock.unlock()
        return val
    }

    private func currentPauseEpoch() -> Int {
        pauseLock.lock()
        let val = pauseEpoch
        pauseLock.unlock()
        return val
    }

    private func cancelSpeak(gen: Int) {
        let start = clock.ms()
        cancelledGen = max(cancelledGen, gen)
        let wasPlaying = (playingChunk != nil && playingChunk!.gen <= gen)
        var dropped = 0
        if pausedGen <= gen {
            playbackPaused = false
            pausedGen = -1
            pendingSystemChunk = nil
            _ = bumpPauseEpoch()
        }
        if wasPlaying {
            nullPlaybackTimer?.cancel()
            nullPlaybackTimer = nil
            playingChunk = nil
            pendingSystemChunk = nil
            dropped += 1
            if !options.outputNull {
                let tmpWav = currentKokoroTempWav
                currentKokoroTempWav = nil
                DispatchQueue.main.async {
                    self.activeUtterance = nil
                    self.synthPausedFlag = false
                    self.synthesizer.stopSpeaking(at: .immediate)
                    self.audioPlayer?.delegate = nil
                    self.audioPlayer?.stop()
                    self.audioPlayer = nil
                    if let tmp = tmpWav {
                        try? FileManager.default.removeItem(at: tmp)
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
            "meterSilentMs": (wasPlaying && !options.outputNull) ? resetMs : NSNull(),
            "droppedChunks": dropped,
            "staleDropped": stale
        ])
    }

    private func pauseSpeak(gen: Int, on: Bool) {
        let reqMono = clock.ms()
        let turn = playingChunk?.turn ?? ""
        let hadChunk = (playingChunk != nil && !playbackPaused)
        let myEpoch = bumpPauseEpoch()

        if on {
            playbackPaused = true
            pausedGen = gen
            if options.outputNull {
                emitter.emit([
                    "ev": "playback.paused",
                    "turn": turn,
                    "gen": gen,
                    "on": true,
                    "requestMono": reqMono,
                    "silentMono": NSNull(),
                    "meterSilentMs": NSNull(),
                    "wasAudible": hadChunk
                ])
                return
            }

            meterQueue.async { [weak self] in
                guard let self = self else { return }
                var wasAudible = false
                var appliedMono: Int64 = reqMono
                var hadPlayer = false
                var hadSynth = false

                DispatchQueue.main.sync {
                    self.synthPausedFlag = false
                    if let player = self.audioPlayer {
                        hadPlayer = true
                        if player.isPlaying {
                            player.updateMeters()
                            wasAudible = true
                            player.pause()
                        }
                    }
                    if self.synthesizer.isSpeaking && !self.synthesizer.isPaused {
                        hadSynth = true
                        wasAudible = true
                        _ = self.synthesizer.pauseSpeaking(at: .immediate)
                    }
                    appliedMono = self.clock.ms()
                }

                if !wasAudible {
                    let silentMono = appliedMono
                    let meterSilentMs = max(0, Int(silentMono - reqMono))
                    self.emitter.emit([
                        "ev": "playback.paused",
                        "turn": turn,
                        "gen": gen,
                        "on": true,
                        "requestMono": reqMono,
                        "silentMono": silentMono,
                        "meterSilentMs": meterSilentMs,
                        "wasAudible": false
                    ])
                    return
                }

                // Measure real silence: wait for player/synthesizer pause confirmation and hardware output drain
                let drainMs = Int64(CoreAudioDevices.defaultOutputLatencyMs())
                let deadline = appliedMono + 1000
                var confirmedSilentMono: Int64? = nil

                while self.clock.ms() <= deadline {
                    if self.currentPauseEpoch() != myEpoch || self.shuttingDown {
                        break
                    }
                    var playerSilent = true
                    var synthSilent = true
                    let nowCheck = self.clock.ms()
                    let drained = (nowCheck - appliedMono) >= drainMs

                    DispatchQueue.main.sync {
                        if hadPlayer, let player = self.audioPlayer {
                            if player.isPlaying {
                                playerSilent = false
                            } else {
                                player.updateMeters()
                                let peakDb = player.peakPower(forChannel: 0)
                                playerSilent = (peakDb <= -55.0) || drained
                            }
                        }
                        if hadSynth {
                            synthSilent = !self.synthesizer.isSpeaking || self.synthesizer.isPaused || self.synthPausedFlag
                        }
                    }

                    if playerSilent && synthSilent && drained {
                        confirmedSilentMono = self.clock.ms()
                        break
                    }
                    Thread.sleep(forTimeInterval: 0.005)
                }

                let silentMonoVal: Any = confirmedSilentMono ?? NSNull()
                let meterSilentVal: Any = confirmedSilentMono.map { max(0, Int($0 - reqMono)) } ?? NSNull()
                self.emitter.emit([
                    "ev": "playback.paused",
                    "turn": turn,
                    "gen": gen,
                    "on": true,
                    "requestMono": reqMono,
                    "silentMono": silentMonoVal,
                    "meterSilentMs": meterSilentVal,
                    "wasAudible": true
                ])
            }
            return
        }

        // Resume playback (on == false)
        playbackPaused = false
        pausedGen = -1
        let pending = pendingSystemChunk
        pendingSystemChunk = nil

        if options.outputNull {
            emitter.emit([
                "ev": "playback.paused",
                "turn": turn,
                "gen": gen,
                "on": false,
                "requestMono": reqMono,
                "silentMono": NSNull(),
                "meterSilentMs": NSNull(),
                "wasAudible": false
            ])
            return
        }

        meterQueue.async { [weak self] in
            guard let self = self else { return }
            DispatchQueue.main.sync {
                if let player = self.audioPlayer {
                    if !player.isPlaying {
                        player.play()
                    }
                } else if let chunk = pending {
                    self.speakViaSystemSynthesizer(chunk: chunk)
                } else if self.synthesizer.isPaused {
                    self.synthPausedFlag = false
                    _ = self.synthesizer.continueSpeaking()
                }
            }
            self.emitter.emit([
                "ev": "playback.paused",
                "turn": turn,
                "gen": gen,
                "on": false,
                "requestMono": reqMono,
                "silentMono": NSNull(),
                "meterSilentMs": NSNull(),
                "wasAudible": false
            ])
        }
    }

    private func performShutdown() {
        shuttingDown = true
        _ = bumpPauseEpoch()
        duplexSession = nil
        if captureActive {
            stopCaptureInternal(reason: "shutdown", emitFinal: false, teardownEngine: true)
        } else {
            teardownAudioEngine()
        }
        nullPlaybackTimer?.cancel()
        nullPlaybackTimer = nil
        speakQueue.removeAll()
        playingChunk = nil
        pendingSystemChunk = nil
        playbackPaused = false
        pausedGen = -1
        if !options.outputNull {
            let tmpWav = currentKokoroTempWav
            currentKokoroTempWav = nil
            DispatchQueue.main.async {
                self.activeUtterance = nil
                self.synthPausedFlag = false
                self.synthesizer.stopSpeaking(at: .immediate)
                self.audioPlayer?.delegate = nil
                self.audioPlayer?.stop()
                self.audioPlayer = nil
                if let tmp = tmpWav {
                    try? FileManager.default.removeItem(at: tmp)
                }
            }
        }
        emitter.emit(["ev": "bye"])
    }
}

let opts = WorkerOptions.parse(CommandLine.arguments)
let worker = VoiceWorker(options: opts)
worker.run()
