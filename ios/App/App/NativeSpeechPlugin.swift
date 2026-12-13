import Foundation
import AVFoundation
import Speech
import Capacitor

@objc(NativeSpeechPlugin)
public class NativeSpeechPlugin: CAPPlugin, CAPBridgedPlugin, AVSpeechSynthesizerDelegate {
    public let identifier = "NativeSpeechPlugin"
    public let jsName = "NativeSpeech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermissions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startListening", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopListening", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelListening", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speakText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSpeaking", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getVoices", returnType: CAPPluginReturnPromise)
    ]

    private let audioEngine = AVAudioEngine()
    private var speechRecognizer: SFSpeechRecognizer?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var isListening = false
    private var lastTranscript = ""
    private var hasAudioTap = false

    private let synthesizer = AVSpeechSynthesizer()
    private var activeSpeakCall: CAPPluginCall?

    override public func load() {
        super.load()
        synthesizer.delegate = self
    }

    @objc public func isAvailable(_ call: CAPPluginCall) {
        let localeId = call.getString("locale") ?? Locale.current.identifier
        let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) ?? SFSpeechRecognizer()
        call.resolve([
            "speechRecognitionAvailable": recognizer?.isAvailable ?? false,
            "ttsAvailable": true
        ])
    }

    @objc override public func checkPermissions(_ call: CAPPluginCall) {
        let speechStatus = mapSpeechAuth(SFSpeechRecognizer.authorizationStatus())
        let micStatus = mapMicPermission(AVAudioSession.sharedInstance().recordPermission)
        call.resolve([
            "speechRecognition": speechStatus,
            "microphone": micStatus
        ])
    }

    @objc override public func requestPermissions(_ call: CAPPluginCall) {
        requestAllSpeechPermissions { speechStatus, micStatus in
            call.resolve([
                "speechRecognition": speechStatus,
                "microphone": micStatus
            ])
        }
    }

    @objc public func startListening(_ call: CAPPluginCall) {
        let localeId = call.getString("locale") ?? "en-US"
        let partialResults = call.getBool("partialResults") ?? true

        requestAllSpeechPermissions { speechStatus, micStatus in
            guard micStatus == "granted" else {
                call.reject("Microphone permission was denied. Enable Microphone access in iOS Settings.")
                return
            }
            guard speechStatus == "granted" else {
                call.reject("Speech Recognition permission was denied. Enable Speech Recognition in iOS Settings.")
                return
            }

            DispatchQueue.main.async {
                self.beginRecognition(localeId: localeId, partialResults: partialResults, call: call)
            }
        }
    }

    @objc public func stopListening(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let captured = self.lastTranscript
            self.teardownRecognition(cancelTask: false)
            call.resolve(["transcript": captured])
        }
    }

    @objc public func cancelListening(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.teardownRecognition(cancelTask: true)
            call.resolve(["cancelled": true])
        }
    }

    @objc public func speakText(_ call: CAPPluginCall) {
        let text = (call.getString("text") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            call.resolve(["completed": true])
            return
        }

        let language = call.getString("language") ?? "en-US"
        let webRate = Float(call.getDouble("rate") ?? 1.0)
        let webPitch = Float(call.getDouble("pitch") ?? 1.0)
        let voiceHint = call.getString("voiceHint")?.lowercased() ?? ""

        DispatchQueue.main.async {
            if self.synthesizer.isSpeaking {
                self.synthesizer.stopSpeaking(at: .immediate)
            }
            if let previous = self.activeSpeakCall {
                self.activeSpeakCall = nil
                previous.resolve(["completed": false, "interrupted": true])
            }

            if self.isListening {
                self.teardownRecognition(cancelTask: true)
            }

            do {
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
                try session.setActive(true)
            } catch {
                // Non-fatal fallback; AVSpeechSynthesizer can still output audio in default route
            }

            let utterance = AVSpeechUtterance(string: text)
            let clampedRate = min(
                max(AVSpeechUtteranceDefaultSpeechRate * max(0.5, min(2.0, webRate)), AVSpeechUtteranceMinimumSpeechRate),
                AVSpeechUtteranceMaximumSpeechRate
            )
            utterance.rate = clampedRate
            utterance.pitchMultiplier = max(0.5, min(1.8, webPitch))
            utterance.voice = self.selectBestVoice(language: language, voiceHint: voiceHint)

            self.activeSpeakCall = call
            self.synthesizer.speak(utterance)
        }
    }

    @objc public func stopSpeaking(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.synthesizer.isSpeaking {
                self.synthesizer.stopSpeaking(at: .immediate)
            }
            if let pending = self.activeSpeakCall {
                self.activeSpeakCall = nil
                pending.resolve(["completed": false, "stopped": true])
            }
            call.resolve(["stopped": true])
        }
    }

    @objc public func getVoices(_ call: CAPPluginCall) {
        let voices = AVSpeechSynthesisVoice.speechVoices().map { voice -> [String: Any] in
            return [
                "id": voice.identifier,
                "name": voice.name,
                "language": voice.language,
                "quality": voice.quality == .enhanced ? "enhanced" : "default"
            ]
        }
        call.resolve(["voices": voices])
    }

    // MARK: - AVSpeechSynthesizerDelegate

    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        DispatchQueue.main.async {
            if let call = self.activeSpeakCall {
                self.activeSpeakCall = nil
                call.resolve(["completed": true])
            }
            try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
        }
    }

    public func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        DispatchQueue.main.async {
            if let call = self.activeSpeakCall {
                self.activeSpeakCall = nil
                call.resolve(["completed": false, "cancelled": true])
            }
        }
    }

    // MARK: - Speech Recognition Helpers

    private func beginRecognition(localeId: String, partialResults: Bool, call: CAPPluginCall) {
        teardownRecognition(cancelTask: true)
        lastTranscript = ""

        if synthesizer.isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }

        let locale = Locale(identifier: localeId)
        guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else {
            call.reject("Speech recognition is not supported for this locale on iOS.")
            return
        }
        guard recognizer.isAvailable else {
            call.reject("Speech recognition service is currently unavailable on this device.")
            return
        }
        self.speechRecognizer = recognizer

        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker, .allowBluetooth])
            try session.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            call.reject("Could not configure iOS audio session for dictation: \(error.localizedDescription)")
            return
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = partialResults
        if #available(iOS 13.0, *) {
            request.requiresOnDeviceRecognition = false
        }
        self.recognitionRequest = request

        let inputNode = audioEngine.inputNode
        let recordingFormat = inputNode.outputFormat(forBus: 0)
        guard recordingFormat.channelCount > 0, recordingFormat.sampleRate > 0 else {
            call.reject("No active microphone input format detected.")
            return
        }

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { [weak self] buffer, _ in
            self?.recognitionRequest?.append(buffer)
        }
        hasAudioTap = true

        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            teardownRecognition(cancelTask: true)
            call.reject("Could not start microphone audio engine: \(error.localizedDescription)")
            return
        }

        isListening = true

        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self = self else { return }

            if let result = result {
                let text = result.bestTranscription.formattedString
                DispatchQueue.main.async {
                    self.lastTranscript = text
                    self.notifyListeners("speechResult", data: [
                        "transcript": text,
                        "isFinal": result.isFinal
                    ])
                    if result.isFinal {
                        self.teardownRecognition(cancelTask: false)
                        self.notifyListeners("speechEnd", data: ["transcript": text])
                    }
                }
            }

            if let error = error {
                let nsError = error as NSError
                // Ignore cancellation triggered intentionally by stop/cancel
                let isExpectedCancel = nsError.domain == "kAFAssistantErrorDomain" && (nsError.code == 216 || nsError.code == 209)
                DispatchQueue.main.async {
                    let finalSoFar = self.lastTranscript
                    let wasListening = self.isListening
                    self.teardownRecognition(cancelTask: true)
                    if !isExpectedCancel && wasListening {
                        self.notifyListeners("speechError", data: [
                            "message": error.localizedDescription,
                            "transcript": finalSoFar
                        ])
                    }
                    self.notifyListeners("speechEnd", data: ["transcript": finalSoFar])
                }
            }
        }

        call.resolve(["listening": true, "locale": recognizer.locale.identifier])
    }

    private func teardownRecognition(cancelTask: Bool) {
        isListening = false

        if audioEngine.isRunning {
            audioEngine.stop()
        }
        if hasAudioTap {
            audioEngine.inputNode.removeTap(onBus: 0)
            hasAudioTap = false
        }

        recognitionRequest?.endAudio()
        recognitionRequest = nil

        if cancelTask {
            recognitionTask?.cancel()
        } else {
            recognitionTask?.finish()
        }
        recognitionTask = nil

        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }

    private func selectBestVoice(language: String, voiceHint: String) -> AVSpeechSynthesisVoice? {
        let allVoices = AVSpeechSynthesisVoice.speechVoices()
        let baseLang = String(language.prefix(2)).lowercased()
        let matching = allVoices.filter {
            $0.language.lowercased() == language.lowercased() ||
            $0.language.lowercased().hasPrefix(baseLang)
        }

        if matching.isEmpty {
            return AVSpeechSynthesisVoice(language: language)
        }

        if voiceHint.contains("male") && !voiceHint.contains("female") {
            if let male = matching.first(where: {
                let name = $0.name.lowercased()
                return name.contains("daniel") || name.contains("aaron") || name.contains("arthur") || name.contains("alex") || name.contains("fred") || name.contains("rishi")
            }) {
                return male
            }
        } else if voiceHint.contains("female") {
            if let female = matching.first(where: {
                let name = $0.name.lowercased()
                return name.contains("samantha") || name.contains("karen") || name.contains("kate") || name.contains("serena") || name.contains("victoria") || name.contains("ava")
            }) {
                return female
            }
        }

        if let enhanced = matching.first(where: { $0.quality == .enhanced }) {
            return enhanced
        }
        return matching.first ?? AVSpeechSynthesisVoice(language: language)
    }

    private func requestAllSpeechPermissions(completion: @escaping (String, String) -> Void) {
        let group = DispatchGroup()
        var speechResult = mapSpeechAuth(SFSpeechRecognizer.authorizationStatus())
        var micResult = mapMicPermission(AVAudioSession.sharedInstance().recordPermission)

        if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
            group.enter()
            SFSpeechRecognizer.requestAuthorization { status in
                speechResult = self.mapSpeechAuth(status)
                group.leave()
            }
        }

        if AVAudioSession.sharedInstance().recordPermission == .undetermined {
            group.enter()
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                micResult = granted ? "granted" : "denied"
                group.leave()
            }
        }

        group.notify(queue: .main) {
            completion(speechResult, micResult)
        }
    }

    private func mapSpeechAuth(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
        switch status {
        case .authorized:
            return "granted"
        case .denied, .restricted:
            return "denied"
        case .notDetermined:
            return "prompt"
        @unknown default:
            return "prompt"
        }
    }

    private func mapMicPermission(_ status: AVAudioSession.RecordPermission) -> String {
        switch status {
        case .granted:
            return "granted"
        case .denied:
            return "denied"
        case .undetermined:
            return "prompt"
        @unknown default:
            return "prompt"
        }
    }
}
