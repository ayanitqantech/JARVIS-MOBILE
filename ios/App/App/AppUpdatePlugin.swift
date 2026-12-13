import Foundation
import UIKit
import Capacitor

@objc(AppUpdatePlugin)
public class AppUpdatePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppUpdatePlugin"
    public let jsName = "AppUpdate"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getInstalledAppInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternalUpdatePage", returnType: CAPPluginReturnPromise)
    ]

    @objc public func getInstalledAppInfo(_ call: CAPPluginCall) {
        let info = Bundle.main.infoDictionary ?? [:]
        let packageName = (info["CFBundleIdentifier"] as? String) ?? "com.ayanitqantech.jarvis"
        let versionName = (info["CFBundleShortVersionString"] as? String) ?? "1.2.0"
        let buildNumber = (info["CFBundleVersion"] as? String) ?? "1"
        let versionCode = Int(buildNumber) ?? 1

        let installChannel: String
        #if targetEnvironment(simulator)
        installChannel = "simulator"
        #else
        if Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision") != nil {
            installChannel = "adhoc_or_dev"
        } else if Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" {
            installChannel = "testflight"
        } else {
            installChannel = "appstore"
        }
        #endif

        call.resolve([
            "platform": "ios",
            "packageName": packageName,
            "versionName": versionName,
            "versionCode": versionCode,
            "buildNumber": buildNumber,
            "installChannel": installChannel,
            "systemVersion": UIDevice.current.systemVersion
        ])
    }

    @objc public func openExternalUpdatePage(_ call: CAPPluginCall) {
        guard let rawUrl = call.getString("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              let url = URL(string: rawUrl),
              url.scheme?.lowercased() == "https" else {
            call.reject("A valid https:// update URL is required.")
            return
        }

        DispatchQueue.main.async {
            guard UIApplication.shared.canOpenURL(url) else {
                call.reject("Unable to open the external update page on this device.")
                return
            }
            UIApplication.shared.open(url, options: [:]) { success in
                if success {
                    call.resolve(["opened": true])
                } else {
                    call.reject("Safari declined to open the external update page.")
                }
            }
        }
    }
}
