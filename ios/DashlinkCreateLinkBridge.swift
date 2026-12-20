import Foundation

// Phase 2 (G4) in-app link creation bridge (`createLink`, `setApiBaseUrl`). Spec v3.1 section 6.
//
// The pod compiles against the published Dashlink iOS 1.1.0 pod, which has no G4 API, and the
// G4 API of dashlink-ios (PR #4, ac57ece) is pure Swift (not @objc), so it cannot be referenced
// at compile time or through the Objective-C runtime. The bridge therefore looks the G4 entry
// points up at runtime by their Swift symbol names (dlsym). When they are absent (Dashlink
// 1.1.0 or older) `createLink` / `setApiBaseUrl` reject with `native_version_too_old` (AC-X-1).
// When they are present (a Dashlink iOS build with G4) the bridge delegates to the native
// implementation through the DashlinkG4Thunk trampolines, using layout-compatible mirror
// types for CreateLinkOptions, CreatedLink and DashlinkError.
//
// Note: `DynamicLinks.sdkVersion` is still "1.1.0" on the G4 branch of dashlink-ios, so the
// capability check uses symbol presence rather than the version string.

@_silgen_name("dlsym")
private func dlsymRaw(_ handle: UnsafeMutableRawPointer?, _ symbol: UnsafePointer<CChar>) -> UnsafeMutableRawPointer?

@_silgen_name("DashlinkRNCallSwiftMethod")
private func callSwiftMethod(
    _ fn: UnsafeMutableRawPointer,
    _ options: UnsafeRawPointer,
    _ closureFn: UnsafeRawPointer,
    _ closureCtx: UnsafeRawPointer?,
    _ this: UnsafeMutableRawPointer
)

/// Layout mirror of `Dashlink.CreateLinkOptions` (dashlink-ios PR #4). Field order and types must match.
/// `destinationUrl` is `URL?` (dashlink-ios PR #4 optional destination): `nil` means omitted, so the
/// native SDK leaves `destination_url` out of the request and the template's destination applies.
struct RNMirrorCreateLinkOptions {
    var destinationUrl: URL?
    var templateId: String?
    var deepLinkValue: String?
    var params: [String: String]
    var utmSource: String?
    var utmMedium: String?
    var utmCampaign: String?
    var utmTerm: String?
    var utmContent: String?
    var backHalf: String?
    var title: String?
    var dedupeKey: String?
    var expiresInSeconds: Int?
}

/// Layout mirror of `Dashlink.CreatedLink`.
struct RNMirrorCreatedLink {
    let url: URL
    let backHalf: String
    let domain: String
    let reused: Bool
}

/// Layout mirror of `Dashlink.DashlinkError` (case order and payloads must match).
enum RNMirrorDashlinkError: Error {
    case invalidURL
    case httpStatus(Int)
    case emptyBody
    case decode
    case notConfigured
    case invalidAPIKey
    case unauthorized
    case scopeMissing
    case createDisabled
    case keyOwnerInvalid
    case quotaExceeded
    case rateLimited(retryAfter: TimeInterval?)
    case invalidDestination
    case domainNotAllowed
    case allowListEmpty
    case templateNotFound
    case backHalfTaken
    case network
    case apiError(status: Int, code: String, message: String?)
}

enum DashlinkCreateLinkBridge {
    static let rateLimitFallbackMessage = "Rate limit exceeded. Try again later."

    private static let createSymbol =
        "$s8Dashlink12DynamicLinksC10createLink_10completionyAA06CreateE7OptionsV_ys6ResultOyAA07CreatedE0VAA0A5ErrorOGctF"
    private static let sharedAccessorSymbol = "$s8Dashlink12DynamicLinksC6sharedACvau"
    private static let setApiBaseUrlSymbol = "$s8Dashlink12DynamicLinksC13setApiBaseUrlyy10Foundation3URLVFZ"

    private static func symbol(_ name: String) -> UnsafeMutableRawPointer? {
        // RTLD_DEFAULT == (void *)-2 on Apple platforms.
        name.withCString { dlsymRaw(UnsafeMutableRawPointer(bitPattern: -2), $0) }
    }

    /// `true` when the linked native Dashlink iOS SDK provides the G4 createLink API.
    static var isAvailable: Bool {
        #if arch(arm64) || arch(x86_64)
        return symbol(createSymbol) != nil && symbol(sharedAccessorSymbol) != nil
        #else
        return false
        #endif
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

    static func options(from dict: [String: Any]) -> RNMirrorCreateLinkOptions? {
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
        return RNMirrorCreateLinkOptions(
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
    static func map(_ error: RNMirrorDashlinkError) -> Rejection {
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

    /// Delegates to native `DynamicLinks.shared.createLink`. Completion runs on an arbitrary queue.
    static func createLink(
        _ dict: [String: Any],
        completion: @escaping (_ link: [String: Any]?, _ rejection: Rejection?) -> Void
    ) {
        #if arch(arm64) || arch(x86_64)
        guard let create = symbol(createSymbol), let sharedAccessor = symbol(sharedAccessorSymbol) else {
            completion(nil, tooOld("createLink"))
            return
        }
        guard var options = options(from: dict) else {
            completion(nil, Rejection(code: "invalid_destination", message: "destinationUrl is not a valid URL", userInfo: ["serverCode": "invalid_destination"]))
            return
        }
        typealias Accessor = @convention(thin) () -> UnsafeMutablePointer<UnsafeMutableRawPointer>
        let shared = unsafeBitCast(sharedAccessor, to: Accessor.self)().pointee
        let handler: (Result<RNMirrorCreatedLink, RNMirrorDashlinkError>) -> Void = { result in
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
        withExtendedLifetime(handler) {
            let raw = unsafeBitCast(handler, to: (UnsafeRawPointer, UnsafeRawPointer?).self)
            withUnsafePointer(to: &options) { opts in
                callSwiftMethod(create, UnsafeRawPointer(opts), raw.0, raw.1, shared)
            }
        }
        #else
        completion(nil, tooOld("createLink"))
        #endif
    }

    /// Delegates to native `DynamicLinks.setApiBaseUrl(_:)`. Returns a rejection or nil on success.
    static func setApiBaseUrl(_ url: URL) -> Rejection? {
        guard let setter = symbol(setApiBaseUrlSymbol) else { return tooOld("setApiBaseUrl") }
        var value = url
        typealias SetFn = @convention(thin) (UnsafeRawPointer) -> Void
        withUnsafePointer(to: &value) { unsafeBitCast(setter, to: SetFn.self)(UnsafeRawPointer($0)) }
        return nil
    }
}
