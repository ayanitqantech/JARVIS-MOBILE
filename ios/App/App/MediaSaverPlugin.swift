import Foundation
import UIKit
import Photos
import Capacitor

@objc(MediaSaverPlugin)
public class MediaSaverPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MediaSaverPlugin"
    public let jsName = "MediaSaver"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveToGallery", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareImage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareFile", returnType: CAPPluginReturnPromise)
    ]

    @objc public func saveToGallery(_ call: CAPPluginCall) {
        let rawBase64 = call.getString("base64Data") ?? call.getString("data") ?? ""
        guard let imageData = decodeBase64Payload(rawBase64), !imageData.isEmpty else {
            call.reject("Image base64Data is required.")
            return
        }
        guard UIImage(data: imageData) != nil else {
            call.reject("Invalid image payload.")
            return
        }

        let fileName = sanitizeFileName(call.getString("fileName"), fallback: "jarvis_image.png")

        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                call.reject("Photo Library permission was denied. Enable Photos access in iOS Settings to save images.")
                return
            }

            PHPhotoLibrary.shared().performChanges({
                let request = PHAssetCreationRequest.forAsset()
                let options = PHAssetResourceCreationOptions()
                options.originalFilename = fileName
                request.addResource(with: .photo, data: imageData, options: options)
            }, completionHandler: { success, error in
                if success {
                    call.resolve([
                        "saved": true,
                        "fileName": fileName,
                        "platform": "ios"
                    ])
                } else {
                    call.reject("Failed to save image to Photo Library: \(error?.localizedDescription ?? "Unknown error")")
                }
            })
        }
    }

    @objc public func shareImage(_ call: CAPPluginCall) {
        let rawBase64 = call.getString("base64Data") ?? call.getString("data") ?? ""
        guard let imageData = decodeBase64Payload(rawBase64), !imageData.isEmpty else {
            call.reject("Image base64Data is required.")
            return
        }

        let fileName = sanitizeFileName(call.getString("fileName"), fallback: "jarvis_image.png")
        let title = call.getString("title") ?? "Share Image"

        presentShareSheet(data: imageData, fileName: fileName, subject: title, call: call)
    }

    @objc public func shareFile(_ call: CAPPluginCall) {
        let fileName = sanitizeFileName(call.getString("fileName"), fallback: "jarvis_export.json")
        let title = call.getString("title") ?? "Export File"

        let fileData: Data?
        if let content = call.getString("content") {
            fileData = content.data(using: .utf8)
        } else if let rawBase64 = call.getString("base64Data") ?? call.getString("data") {
            fileData = decodeBase64Payload(rawBase64)
        } else {
            fileData = nil
        }

        guard let payload = fileData, !payload.isEmpty else {
            call.reject("File content or base64Data is required.")
            return
        }

        presentShareSheet(data: payload, fileName: fileName, subject: title, call: call)
    }

    // MARK: - Helpers

    private func presentShareSheet(data: Data, fileName: String, subject: String, call: CAPPluginCall) {
        do {
            let sharedDir = try prepareSharedMediaDirectory()
            pruneExpiredFiles(in: sharedDir)
            let fileURL = sharedDir.appendingPathComponent("\(UUID().uuidString.prefix(8))_\(fileName)", isDirectory: false)
            try data.write(to: fileURL, options: [.atomic])

            DispatchQueue.main.async {
                guard let presenter = self.topMostViewController() else {
                    call.reject("Unable to locate active view controller to present share sheet.")
                    return
                }

                let activityVC = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
                activityVC.setValue(subject, forKey: "subject")

                if let popover = activityVC.popoverPresentationController {
                    popover.sourceView = presenter.view
                    popover.sourceRect = CGRect(
                        x: presenter.view.bounds.midX,
                        y: presenter.view.bounds.maxY - 64,
                        width: 1,
                        height: 1
                    )
                    popover.permittedArrowDirections = [.down, .up]
                }

                activityVC.completionWithItemsHandler = { activityType, completed, _, error in
                    if let error = error {
                        call.reject("Share failed: \(error.localizedDescription)")
                        return
                    }
                    call.resolve([
                        "shared": true,
                        "completed": completed,
                        "activityType": activityType?.rawValue ?? ""
                    ])
                }

                presenter.present(activityVC, animated: true)
            }
        } catch {
            call.reject("Failed to prepare shared file: \(error.localizedDescription)")
        }
    }

    private func prepareSharedMediaDirectory() throws -> URL {
        let cacheDir = try FileManager.default.url(
            for: .cachesDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let dir = cacheDir.appendingPathComponent("shared_media", isDirectory: true)
        if !FileManager.default.fileExists(atPath: dir.path) {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        return dir
    }

    private func pruneExpiredFiles(in directory: URL) {
        let cutoff = Date().addingTimeInterval(-86400)
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: [.contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        for url in files {
            if let values = try? url.resourceValues(forKeys: [.contentModificationDateKey]),
               let modified = values.contentModificationDate,
               modified < cutoff {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }

    private func decodeBase64Payload(_ input: String) -> Data? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let payload: String
        if let commaIndex = trimmed.firstIndex(of: ","), trimmed[..<commaIndex].contains(";base64") {
            payload = String(trimmed[trimmed.index(after: commaIndex)...])
        } else {
            payload = trimmed
        }
        return Data(base64Encoded: payload, options: .ignoreUnknownCharacters)
    }

    private func sanitizeFileName(_ raw: String?, fallback: String) -> String {
        let base = URL(fileURLWithPath: raw ?? "").lastPathComponent
        let cleaned = base.replacingOccurrences(of: "[^A-Za-z0-9._-]", with: "_", options: .regularExpression)
        if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
            return fallback
        }
        return cleaned
    }

    private func topMostViewController() -> UIViewController? {
        guard let root = self.bridge?.viewController else { return nil }
        var current = root
        while let presented = current.presentedViewController, !presented.isBeingDismissed {
            current = presented
        }
        return current
    }
}
