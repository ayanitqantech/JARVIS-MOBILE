import Foundation
import Security
import Capacitor

@objc(SecureKeyStorePlugin)
public class SecureKeyStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecureKeyStorePlugin"
    public let jsName = "SecureKeyStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setItem", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getItem", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeItem", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearAll", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getDiagnostics", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPersistentValue", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPersistentValue", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removePersistentValue", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAllPersistentValues", returnType: CAPPluginReturnPromise)
    ]

    private let keychainService = "com.ayanitqantech.jarvis.keystore"
    private let defaultNamespace = "default"
    private let persistentFileName = "jarvis_persistent_state.json"
    private let queue = DispatchQueue(label: "com.ayanitqantech.jarvis.securestore", qos: .userInitiated)

    private struct KeychainEnvelope: Codable {
        let v: Int
        let ns: String
        let value: String
    }

    @objc public func setItem(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Key is required")
            return
        }
        guard let value = call.getString("value") else {
            call.reject("Value is required")
            return
        }
        let namespace = normalizedNamespace(call.getString("namespace"))

        queue.async {
            do {
                let envelope = KeychainEnvelope(v: 1, ns: namespace, value: value)
                let payload = try JSONEncoder().encode(envelope)
                try self.upsertKeychainItem(account: key, data: payload)
                call.resolve([
                    "stored": true,
                    "storageMode": "ios_keychain"
                ])
            } catch {
                call.reject("Failed to store item securely in Keychain: \(error.localizedDescription)")
            }
        }
    }

    @objc public func getItem(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Key is required")
            return
        }

        queue.async {
            let result = self.readKeychainItem(account: key)
            switch result {
            case .notFound:
                call.resolve([
                    "value": NSNull(),
                    "status": "missing",
                    "recoverable": true
                ])
            case .success(let envelope):
                call.resolve([
                    "value": envelope.value,
                    "status": "ok",
                    "recoverable": true
                ])
            case .rawString(let raw):
                call.resolve([
                    "value": raw,
                    "status": "ok",
                    "recoverable": true
                ])
            case .corrupted(let status):
                call.resolve([
                    "value": NSNull(),
                    "status": "corrupted",
                    "recoverable": false,
                    "errorMessage": "Keychain entry could not be decoded (OSStatus \(Int(status))). Re-enter credential to restore."
                ])
            }
        }
    }

    @objc public func removeItem(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Key is required")
            return
        }

        queue.async {
            self.deleteKeychainItem(account: key)
            call.resolve(["removed": true])
        }
    }

    @objc public func clearAll(_ call: CAPPluginCall) {
        let requestedNamespace = call.getString("namespace")?.trimmingCharacters(in: .whitespacesAndNewlines)

        queue.async {
            let items = self.listAllKeychainItems()
            var removedCount = 0

            for item in items {
                guard let account = item.account else { continue }
                let shouldDelete: Bool
                if let ns = requestedNamespace, !ns.isEmpty, ns != "*" {
                    shouldDelete = (item.namespace == ns)
                } else {
                    shouldDelete = true
                }

                if shouldDelete {
                    self.deleteKeychainItem(account: account)
                    removedCount += 1
                }
            }

            call.resolve([
                "cleared": true,
                "removedCount": removedCount
            ])
        }
    }

    @objc public func getDiagnostics(_ call: CAPPluginCall) {
        queue.async {
            let items = self.listAllKeychainItems()
            var healthyCount = 0
            var corruptedKeys: [String] = []
            var keyInvalidatedKeys: [String] = []

            for item in items {
                let keyName = item.account ?? "<unknown>"
                switch item.state {
                case .healthy:
                    healthyCount += 1
                case .corrupted:
                    corruptedKeys.append(keyName)
                case .interactionNotAllowed:
                    keyInvalidatedKeys.append(keyName)
                }
            }

            let persistentBytes = self.persistentFileByteSize()
            call.resolve([
                "keystoreReady": true,
                "totalEntries": items.count,
                "healthyCount": healthyCount,
                "corruptedKeys": corruptedKeys,
                "keyInvalidatedKeys": keyInvalidatedKeys,
                "persistentStateBytes": persistentBytes,
                "storageLocation": "ios_keychain_and_app_support"
            ])
        }
    }

    @objc public func setPersistentValue(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Key is required")
            return
        }
        guard let value = call.getString("value") else {
            call.reject("Value is required")
            return
        }

        queue.async {
            var state = self.loadPersistentDictionary()
            state[key] = value
            do {
                try self.savePersistentDictionary(state)
                call.resolve(["stored": true])
            } catch {
                call.reject("Failed to write persistent state: \(error.localizedDescription)")
            }
        }
    }

    @objc public func getPersistentValue(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Key is required")
            return
        }

        queue.async {
            let state = self.loadPersistentDictionary()
            if let value = state[key] {
                call.resolve(["value": value])
            } else {
                call.resolve(["value": NSNull()])
            }
        }
    }

    @objc public func removePersistentValue(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Key is required")
            return
        }

        queue.async {
            var state = self.loadPersistentDictionary()
            state.removeValue(forKey: key)
            do {
                try self.savePersistentDictionary(state)
                call.resolve(["removed": true])
            } catch {
                call.reject("Failed to update persistent state: \(error.localizedDescription)")
            }
        }
    }

    @objc public func getAllPersistentValues(_ call: CAPPluginCall) {
        let prefix = call.getString("prefix") ?? ""

        queue.async {
            let state = self.loadPersistentDictionary()
            var entries: [String: String] = [:]
            for (k, v) in state where prefix.isEmpty || k.hasPrefix(prefix) {
                entries[k] = v
            }
            call.resolve(["entries": entries])
        }
    }

    // MARK: - Keychain Helpers

    private enum KeychainReadResult {
        case notFound
        case success(KeychainEnvelope)
        case rawString(String)
        case corrupted(OSStatus)
    }

    private enum KeychainEntryHealth {
        case healthy
        case corrupted
        case interactionNotAllowed
    }

    private struct KeychainEntrySummary {
        let account: String?
        let namespace: String
        let state: KeychainEntryHealth
    }

    private func normalizedNamespace(_ value: String?) -> String {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? defaultNamespace : trimmed
    }

    private func baseQuery(account: String? = nil) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService
        ]
        if let account = account {
            query[kSecAttrAccount as String] = account
        }
        return query
    }

    private func upsertKeychainItem(account: String, data: Data) throws {
        let lookup = baseQuery(account: account)
        let status = SecItemCopyMatching(lookup as CFDictionary, nil)

        if status == errSecSuccess {
            let attrsToUpdate: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            ]
            let updateStatus = SecItemUpdate(lookup as CFDictionary, attrsToUpdate as CFDictionary)
            if updateStatus == errSecSuccess {
                return
            }
            // Remove stale entry and re-add if attributes changed incompatibly
            SecItemDelete(lookup as CFDictionary)
        }

        var addQuery = baseQuery(account: account)
        addQuery[kSecValueData as String] = data
        addQuery[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly

        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        if addStatus != errSecSuccess {
            throw NSError(
                domain: NSOSStatusErrorDomain,
                code: Int(addStatus),
                userInfo: [NSLocalizedDescriptionKey: "Keychain OSStatus \(addStatus)"]
            )
        }
    }

    private func readKeychainItem(account: String) -> KeychainReadResult {
        var query = baseQuery(account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            return .notFound
        }
        guard status == errSecSuccess, let data = item as? Data else {
            return .corrupted(status)
        }

        if let envelope = try? JSONDecoder().decode(KeychainEnvelope.self, from: data) {
            return .success(envelope)
        }
        if let raw = String(data: data, encoding: .utf8) {
            return .rawString(raw)
        }
        return .corrupted(errSecDecode)
    }

    private func deleteKeychainItem(account: String) {
        let query = baseQuery(account: account)
        SecItemDelete(query as CFDictionary)
    }

    private func listAllKeychainItems() -> [KeychainEntrySummary] {
        var query = baseQuery()
        query[kSecReturnAttributes as String] = true
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound {
            return []
        }
        if status == errSecInteractionNotAllowed {
            return [KeychainEntrySummary(account: nil, namespace: defaultNamespace, state: .interactionNotAllowed)]
        }
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else {
            return []
        }

        return rows.map { row in
            let account = row[kSecAttrAccount as String] as? String
            if let data = row[kSecValueData as String] as? Data {
                if let envelope = try? JSONDecoder().decode(KeychainEnvelope.self, from: data) {
                    return KeychainEntrySummary(account: account, namespace: envelope.ns, state: .healthy)
                }
                if String(data: data, encoding: .utf8) != nil {
                    return KeychainEntrySummary(account: account, namespace: defaultNamespace, state: .healthy)
                }
            }
            return KeychainEntrySummary(account: account, namespace: defaultNamespace, state: .corrupted)
        }
    }

    // MARK: - Persistent Application Support JSON Store (non-secret metadata only)

    private func persistentDirectoryURL() throws -> URL {
        let baseDir = try FileManager.default.url(
            for: .applicationSupportDirectory,
            in: .userDomainMask,
            appropriateFor: nil,
            create: true
        )
        let appDir = baseDir.appendingPathComponent("JARVIS", isDirectory: true)
        if !FileManager.default.fileExists(atPath: appDir.path) {
            try FileManager.default.createDirectory(at: appDir, withIntermediateDirectories: true)
        }
        return appDir
    }

    private func persistentFileURL() throws -> URL {
        return try persistentDirectoryURL().appendingPathComponent(persistentFileName, isDirectory: false)
    }

    private func loadPersistentDictionary() -> [String: String] {
        guard let url = try? persistentFileURL(),
              FileManager.default.fileExists(atPath: url.path),
              let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode([String: String].self, from: data) else {
            return [:]
        }
        return decoded
    }

    private func savePersistentDictionary(_ dict: [String: String]) throws {
        let url = try persistentFileURL()
        let data = try JSONEncoder().encode(dict)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUnlock])
    }

    private func persistentFileByteSize() -> Int {
        guard let url = try? persistentFileURL(),
              let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let size = attrs[.size] as? NSNumber else {
            return 0
        }
        return size.intValue
    }
}
