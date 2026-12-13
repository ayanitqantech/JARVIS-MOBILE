import Foundation
import UIKit
import AuthenticationServices
import CommonCrypto
import Capacitor

@objc(GoogleDriveOAuthPlugin)
public class GoogleDriveOAuthPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "GoogleDriveOAuthPlugin"
    public let jsName = "GoogleDriveOAuth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorizeGoogleDrive", returnType: CAPPluginReturnPromise)
    ]

    private var activeAuthSession: ASWebAuthenticationSession?

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        if let window = self.bridge?.viewController?.view.window {
            return window
        }
        if let activeScene = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive }),
           let keyWindow = activeScene.windows.first(where: { $0.isKeyWindow }) ?? activeScene.windows.first {
            return keyWindow
        }
        return ASPresentationAnchor()
    }

    @objc public func authorizeGoogleDrive(_ call: CAPPluginCall) {
        guard let clientId = call.getString("clientId")?.trimmingCharacters(in: .whitespacesAndNewlines),
              !clientId.isEmpty else {
            call.reject("iOS Google Drive OAuth Client ID is required.")
            return
        }

        let scope = call.getString("scope") ?? "https://www.googleapis.com/auth/drive.appdata"
        let callbackScheme = resolveCallbackScheme(clientId: clientId, customScheme: call.getString("callbackScheme"))
        let redirectUri = call.getString("redirectUri") ?? "\(callbackScheme):/oauth2redirect"

        guard let codeVerifier = generateRandomBase64URL(byteCount: 48),
              let state = generateRandomBase64URL(byteCount: 24) else {
            call.reject("Unable to generate secure PKCE verifier.")
            return
        }
        let codeChallenge = sha256Base64URL(codeVerifier)

        var components = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")
        components?.queryItems = [
            URLQueryItem(name: "client_id", value: clientId),
            URLQueryItem(name: "redirect_uri", value: redirectUri),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: scope),
            URLQueryItem(name: "code_challenge", value: codeChallenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "prompt", value: "consent")
        ]

        guard let authURL = components?.url else {
            call.reject("Invalid Google OAuth authorization URL.")
            return
        }

        DispatchQueue.main.async {
            let session = ASWebAuthenticationSession(
                url: authURL,
                callbackURLScheme: callbackScheme
            ) { [weak self] callbackURL, error in
                self?.activeAuthSession = nil

                if let authError = error as? ASWebAuthenticationSessionError,
                   authError.code == .canceledLogin {
                    call.reject("Google Drive sign-in was cancelled.")
                    return
                }
                if let error = error {
                    call.reject("Google Drive sign-in failed: \(error.localizedDescription)")
                    return
                }
                guard let callbackURL = callbackURL,
                      let parsed = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false) else {
                    call.reject("Google Drive sign-in did not return an authorization callback.")
                    return
                }

                let queryMap = Dictionary(
                    (parsed.queryItems ?? []).compactMap { item -> (String, String)? in
                        guard let value = item.value else { return nil }
                        return (item.name, value)
                    },
                    uniquingKeysWith: { _, latest in latest }
                )

                if let oauthError = queryMap["error"] {
                    call.reject("Google Drive authorization rejected: \(oauthError)")
                    return
                }

                guard queryMap["state"] == state,
                      let authCode = queryMap["code"],
                      !authCode.isEmpty else {
                    call.reject("Google Drive OAuth response failed state or code validation.")
                    return
                }

                self?.exchangeAuthorizationCode(
                    clientId: clientId,
                    code: authCode,
                    codeVerifier: codeVerifier,
                    redirectUri: redirectUri,
                    call: call
                )
            }

            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.activeAuthSession = session

            if !session.start() {
                self.activeAuthSession = nil
                call.reject("Could not start ASWebAuthenticationSession for Google Drive.")
            }
        }
    }

    private func exchangeAuthorizationCode(
        clientId: String,
        code: String,
        codeVerifier: String,
        redirectUri: String,
        call: CAPPluginCall
    ) {
        guard let tokenURL = URL(string: "https://oauth2.googleapis.com/token") else {
            call.reject("Invalid Google token endpoint.")
            return
        }

        var request = URLRequest(url: tokenURL)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")

        var bodyComponents = URLComponents()
        bodyComponents.queryItems = [
            URLQueryItem(name: "client_id", value: clientId),
            URLQueryItem(name: "code", value: code),
            URLQueryItem(name: "code_verifier", value: codeVerifier),
            URLQueryItem(name: "grant_type", value: "authorization_code"),
            URLQueryItem(name: "redirect_uri", value: redirectUri)
        ]
        request.httpBody = bodyComponents.percentEncodedQuery?.data(using: .utf8)

        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error = error {
                call.reject("Google token exchange failed: \(error.localizedDescription)")
                return
            }
            guard let httpResponse = response as? HTTPURLResponse,
                  let data = data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                call.reject("Invalid response from Google token endpoint.")
                return
            }

            guard (200...299).contains(httpResponse.statusCode),
                  let accessToken = json["access_token"] as? String,
                  !accessToken.isEmpty else {
                let errMsg = (json["error_description"] as? String)
                    ?? (json["error"] as? String)
                    ?? "HTTP \(httpResponse.statusCode)"
                call.reject("Google Drive token exchange rejected: \(errMsg)")
                return
            }

            let expiresIn = (json["expires_in"] as? Int) ?? 3500
            let tokenType = (json["token_type"] as? String) ?? "Bearer"
            let grantedScope = (json["scope"] as? String) ?? ""

            call.resolve([
                "accessToken": accessToken,
                "expiresIn": expiresIn,
                "tokenType": tokenType,
                "scope": grantedScope
            ])
        }.resume()
    }

    private func resolveCallbackScheme(clientId: String, customScheme: String?) -> String {
        if let explicit = customScheme?.trimmingCharacters(in: .whitespacesAndNewlines), !explicit.isEmpty {
            return explicit
        }
        let suffix = ".apps.googleusercontent.com"
        if clientId.hasSuffix(suffix) {
            let prefix = String(clientId.dropLast(suffix.count))
            if !prefix.isEmpty {
                return "com.googleusercontent.apps.\(prefix)"
            }
        }
        return "com.ayanitqantech.jarvis"
    }

    private func generateRandomBase64URL(byteCount: Int) -> String? {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        let status = SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes)
        guard status == errSecSuccess else { return nil }
        return base64URLEncode(Data(bytes))
    }

    private func sha256Base64URL(_ input: String) -> String {
        let data = Data(input.utf8)
        var digest = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        data.withUnsafeBytes { rawBuffer in
            _ = CC_SHA256(rawBuffer.baseAddress, CC_LONG(data.count), &digest)
        }
        return base64URLEncode(Data(digest))
    }

    private func base64URLEncode(_ data: Data) -> String {
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
