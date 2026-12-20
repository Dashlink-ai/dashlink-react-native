import Foundation
import Dashlink

// Phase 2 (G4) in-app link creation bridge (`createLink`, `setApiBaseUrl`). Spec v3.1 section 6.
//
// Release 1.2.0: the pod depends on Dashlink iOS ~> 1.2.0, which ships the public Swift G4 API
// (`DynamicLinks.shared.createLink(_:completion:)`, `DynamicLinks.setApiBaseUrl(_:)`,
// `CreateLinkOptions`, `CreatedLink`, `DashlinkError`). The bridge calls that API directly.
// The runtime symbol lookup, layout mirrors and assembly Swift calling-convention trampoline that were used
// while the wrapper compiled against Dashlink iOS 1.1.0 are removed.
//
// If the linked native Dashlink iOS SDK is older than 1.2.0, `createLink` / `setApiBaseUrl`
// reject with `native_version_too_old` (AC-X-1).

enum DashlinkCreateLinkBridge {
    static let rateLimitFallbackMessage = "Rate limit exceeded. Try again later."

    /// `true` when the linked native Dashlink iOS SDK is 1.2.0 or newer (ships the G4 createLink API).
    static var isAvailable: Bool {
        DashlinkModule.versionAtLeast(DynamicLinks.sdkVersion, "1.2.0")
    }

    struct Rejection {
        let code: String
        let message: String
        let userInfo: [String: Any]
    }

    static func tooOld(_ method: String) -> Rejection {
        Rejection(
            code: "native_version_too_old",
            message: "Dashlink.\(method)() requires a native Dashlink iOS SDK with the G4 createLink API (1.2.0 or newer)",
            userInfo: [:]
        )
    }

    private static func str(_ d: [String: Any], _ key: String) -> String? {
        guard let s = d[key] as? String, !s.isEmpty else { return nil }
        return s
    }

    static func options(from dict: [String: Any]) -> CreateLinkOptions? {
        // Omitted or blank destinationUrl stays nil (never a placeholder URL), so a template-only
        // createLink uses the template's destination (spec v3.1 section 6 req 3(a), AC-G4-15).
        let destination = ((dict["destinationUrl"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var url: URL? = nil
        if !destination.isEmpty {
            guard let parsed = URL(string: destination) else { return nil }
            url = parsed
        }
        var params: [String: String] = [:]
        if let p = dict["params"] as? [String: Any] {
            for (k, v) in p { if let s = v as? String { params[k] = s } }
        }
        let utm = dict["utm"] as? [String: Any] ?? [:]
        let expires = (dict["expiresInSeconds"] as? NSNumber)?.intValue
        return CreateLinkOptions(
            destinationUrl: url,
            templateId: str(dict, "templateId"),
            deepLinkValue: str(dict, "deepLinkValue"),
            params: params,
            utmSource: str(utm, "source"),
            utmMedium: str(utm, "medium"),
            utmCampaign: str(utm, "campaign"),
            utmTerm: str(utm, "term"),
            utmContent: str(utm, "content"),
            backHalf: str(dict, "backHalf"),
            title: str(dict, "title"),
            dedupeKey: str(dict, "dedupeKey"),
            expiresInSeconds: expires
        )
    }

    static func looksLikeHTML(_ message: String) -> Bool {
        message.range(of: #"<\s*(!doctype|html|head|body|title|h1|div|p)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// Maps a native G4 error to the spec v3.1 section 6 codes (same mapping as Flutter PR #6).
    static func map(_ error: DashlinkError) -> Rejection {
        var code = "api_error"
        var info: [String: Any] = [:]
        var message = "createLink failed"
        switch error {
        case .unauthorized, .notConfigured, .invalidAPIKey:
            code = "unauthorized"
            info["statusCode"] = 401
            if case .notConfigured = error { info["serverCode"] = "not_configured" }
        case .scopeMissing:
            code = "scope_missing"; info["serverCode"] = "scope_missing"
        case .createDisabled:
            code = "sdk_create_disabled"; info["serverCode"] = "sdk_create_disabled"
        case .keyOwnerInvalid:
            code = "key_owner_invalid"; info["serverCode"] = "key_owner_invalid"
        case .quotaExceeded:
            code = "quota_exceeded"; info["serverCode"] = "quota_exceeded"; info["statusCode"] = 402
        case .rateLimited(let retryAfter):
            code = "rate_limited"; info["statusCode"] = 429
            if let retryAfter, retryAfter.isFinite, retryAfter >= 0 { info["retryAfterSeconds"] = Int(retryAfter) }
            message = rateLimitFallbackMessage
        case .invalidDestination:
            code = "invalid_destination"; info["serverCode"] = "invalid_destination"
        case .domainNotAllowed:
            code = "domain_not_allowed"; info["serverCode"] = "domain_not_allowed"
        case .allowListEmpty:
            code = "allow_list_empty"; info["serverCode"] = "allow_list_empty"
        case .templateNotFound:
            code = "template_not_found"; info["serverCode"] = "template_not_found"
        case .backHalfTaken:
            code = "back_half_taken"; info["serverCode"] = "back_half_taken"
        case .network:
            code = "network"
        case .apiError(let status, let serverCode, let serverMessage):
            info["statusCode"] = status
            info["serverCode"] = serverCode
            if status == 429 || serverCode == "rate_limited" || serverCode == "daily_cap_exceeded" {
                // Option A: any HTTP 429, including a proxy HTML page, is rate_limited.
                code = "rate_limited"
                message = rateLimitFallbackMessage
            } else {
                code = "api_error"
                if let serverMessage, !serverMessage.isEmpty, !looksLikeHTML(serverMessage) { message = serverMessage }
            }
        case .invalidURL:
            code = "invalid_argument"
        default:
            code = "api_error"
        }
        return Rejection(code: code, message: message, userInfo: info)
    }

    /// Delegates to native `DynamicLinks.shared.createLink(_:completion:)`.
    static func createLink(
        _ dict: [String: Any],
        completion: @escaping (_ link: [String: Any]?, _ rejection: Rejection?) -> Void
    ) {
        guard isAvailable else {
            completion(nil, tooOld("createLink"))
            return
        }
        guard let options = options(from: dict) else {
            completion(nil, Rejection(code: "invalid_destination", message: "destinationUrl is not a valid URL", userInfo: ["serverCode": "invalid_destination"]))
            return
        }
        DynamicLinks.shared.createLink(options) { result in
            switch result {
            case .success(let link):
                completion([
                    "url": link.url.absoluteString,
                    "backHalf": link.backHalf,
                    "domain": link.domain,
                    "reused": link.reused,
                ], nil)
            case .failure(let error):
                completion(nil, map(error))
            }
        }
    }

    /// Delegates to native `DynamicLinks.setApiBaseUrl(_:)`. Returns a rejection or nil on success.
    static func setApiBaseUrl(_ url: URL) -> Rejection? {
        guard isAvailable else { return tooOld("setApiBaseUrl") }
        DynamicLinks.setApiBaseUrl(url)
        return nil
    }
}
