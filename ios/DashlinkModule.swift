import Foundation
import Dashlink
import React

@objc(Dashlink)
final class DashlinkModule: NSObject {

    /// Hosts set through this bridge (the native SDK stores them lowercased).
    private var bridgeHosts: [String] = []
    /// Last key passed to configure() through this bridge, kept as given for key.present.
    private var lastConfiguredKey: String?

    @objc static func requiresMainQueueSetup() -> Bool { true }

    @objc(configure:resolver:rejecter:)
    func configure(_ apiKey: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        DynamicLinks.configure(apiKey: apiKey)
        lastConfiguredKey = apiKey
        BridgeLogger.info("configure: key=\(BridgeLogger.maskAPIKey(apiKey))")
        resolve(nil)
    }

    @objc(setDynamicLinkHosts:resolver:rejecter:)
    func setDynamicLinkHosts(
        _ hosts: [String],
        resolve: RCTPromiseResolveBlock,
        reject: RCTPromiseRejectBlock
    ) {
        let list = hosts.compactMap { $0 as? String }
        bridgeHosts = list
        DynamicLinks.shared.dynamicLinkHosts = Set(list.map { $0.lowercased() })
        BridgeLogger.info("hosts set: count=\(list.count) hosts=\(list.joined(separator: ","))")
        resolve(nil)
    }

    @objc(getDynamicLink:rejecter:)
    func getDynamicLink(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        BridgeLogger.debug("getDynamicLink start")
        DynamicLinks.shared.performDeferredCheckIfNeeded { link, error in
            if let error {
                BridgeLogger.error("getDynamicLink finish: error=\(error.localizedDescription)")
                reject("resolve", error.localizedDescription, error)
                return
            }
            Self.logResolved("getDynamicLink", link)
            resolve(Self.map(link))
        }
    }

    @objc(handleUniversalLink:resolver:rejecter:)
    func handleUniversalLink(_ urlString: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        guard let url = URL(string: urlString) else {
            reject("invalid_url", "url required", nil)
            return
        }
        BridgeLogger.debug("handleUniversalLink start")
        DynamicLinks.shared.handleUniversalLink(url) { link, error in
            if let error {
                BridgeLogger.error("handleUniversalLink finish: error=\(error.localizedDescription)")
                reject("resolve", error.localizedDescription, error)
                return
            }
            Self.logResolved("handleUniversalLink", link)
            resolve(Self.map(link))
        }
    }

    // MARK: - Phase 1 (G2 stored links)
    //
    // Uses the Dashlink iOS 1.1.0 API (spec v3.1 section 3): DynamicLinks.shared.firstLink,
    // .latestLink and clearStoredLinks(). The podspec requires Dashlink ~> 1.1.0.

    @objc(getFirstLink:rejecter:)
    func getFirstLink(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        resolve(Self.map(DynamicLinks.shared.firstLink))
    }

    @objc(getLatestLink:rejecter:)
    func getLatestLink(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        resolve(Self.map(DynamicLinks.shared.latestLink))
    }

    @objc(clearStoredLinks:rejecter:)
    func clearStoredLinks(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        DynamicLinks.shared.clearStoredLinks()
        resolve(nil)
    }

    // MARK: - Probabilistic matching opt-out
    //
    // iOS has no probabilistic matching (spec section 7, D4 = C), so the setter is a
    // no-op and the getter reports false.

    @objc(setProbabilisticMatchingEnabled:resolver:rejecter:)
    func setProbabilisticMatchingEnabled(
        _ enabled: Bool,
        resolve: RCTPromiseResolveBlock,
        reject: RCTPromiseRejectBlock
    ) {
        resolve(nil)
    }

    @objc(isProbabilisticMatchingEnabled:rejecter:)
    func isProbabilisticMatchingEnabled(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        resolve(false)
    }

    // MARK: - Phase 2 (G3) diagnostics
    //
    // Implemented in the bridge (IntegrationValidator.swift, BridgeLogger.swift) so it
    // builds and runs against the published Dashlink iOS 1.1.0 pod, which does not ship
    // the G3 API yet. validateIntegration never publishes analytics.

    @objc(enableLogging:resolver:rejecter:)
    func enableLogging(
        _ level: String?,
        resolve: RCTPromiseResolveBlock,
        reject: RCTPromiseRejectBlock
    ) {
        guard Self.nativeSupportsDiagnostics else {
            reject("native_version_too_old", Self.nativeTooOldMessage("enableLogging"), nil)
            return
        }
        BridgeLogger.level = BridgeLogger.Level(name: level)
        resolve(nil)
    }

    @objc(validateIntegration:rejecter:)
    func validateIntegration(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        guard Self.nativeSupportsDiagnostics else {
            reject("native_version_too_old", Self.nativeTooOldMessage("validateIntegration"), nil)
            return
        }
        let hosts = bridgeHosts.isEmpty ? Array(DynamicLinks.shared.dynamicLinkHosts) : bridgeHosts
        RNIntegrationValidator().validate(rawAPIKey: configuredRawAPIKey(), hosts: hosts) { report in
            resolve(report)
        }
    }

    // MARK: - Phase 2 (G4) in-app link creation
    //
    // Delegates to the native Dashlink iOS G4 API when the linked pod provides it
    // (runtime symbol lookup, see DashlinkCreateLinkBridge.swift). Against the pinned
    // Dashlink ~> 1.1.0 pod the symbols are absent and both methods reject with
    // `native_version_too_old` (AC-X-1). Error details (statusCode, serverCode,
    // retryAfterSeconds) are carried in the NSError userInfo, which RN exposes as
    // `error.userInfo`.

    private static func rejectG4(_ reject: RCTPromiseRejectBlock, _ r: DashlinkCreateLinkBridge.Rejection) {
        let error = NSError(domain: "ai.dashlink.rn", code: 0, userInfo: r.userInfo)
        reject(r.code, r.message, error)
    }

    @objc(createLink:resolver:rejecter:)
    func createLink(
        _ options: NSDictionary?,
        resolve: @escaping RCTPromiseResolveBlock,
        reject: @escaping RCTPromiseRejectBlock
    ) {
        guard DashlinkCreateLinkBridge.isAvailable else {
            Self.rejectG4(reject, DashlinkCreateLinkBridge.tooOld("createLink"))
            return
        }
        let dict = (options as? [String: Any]) ?? [:]
        BridgeLogger.debug("createLink start")
        DashlinkCreateLinkBridge.createLink(dict) { link, rejection in
            if let rejection {
                BridgeLogger.error("createLink finish: error=\(rejection.code)")
                Self.rejectG4(reject, rejection)
                return
            }
            BridgeLogger.info("createLink finish: reused=\((link?["reused"] as? Bool) ?? false)")
            resolve(link)
        }
    }

    @objc(setApiBaseUrl:resolver:rejecter:)
    func setApiBaseUrl(
        _ url: String?,
        resolve: RCTPromiseResolveBlock,
        reject: RCTPromiseRejectBlock
    ) {
        if let rejection = DashlinkCreateLinkBridge.setApiBaseUrl(URL(string: url ?? "") ?? URL(fileURLWithPath: "/")) {
            Self.rejectG4(reject, rejection)
            return
        }
        resolve(nil)
    }

    // MARK: - AC-X-1 native version guard

    /// G3 diagnostics need native Dashlink iOS 1.1.0 or newer. The pod is linked at build
    /// time, so this reads the native SDK's own version constant at runtime.
    private static var nativeSupportsDiagnostics: Bool {
        versionAtLeast(DynamicLinks.sdkVersion, "1.1.0")
    }

    private static func nativeTooOldMessage(_ method: String) -> String {
        "Dashlink.\(method)() requires the native Dashlink iOS SDK 1.1.0 or newer"
    }

    /// Numeric compare of dotted versions ("1.1" == "1.1.0"); unparsable versions count as too old.
    static func versionAtLeast(_ version: String, _ minimum: String) -> Bool {
        func parts(_ v: String) -> [Int]? {
            let core = v.trimmingCharacters(in: .whitespacesAndNewlines)
                .split(separator: "-", maxSplits: 1).first.map(String.init) ?? ""
            let nums = core.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
            guard !nums.isEmpty, nums.allSatisfy({ $0 != nil }) else { return nil }
            return nums.map { $0! }
        }
        guard var a = parts(version), let b = parts(minimum) else { return false }
        while a.count < b.count { a.append(0) }
        var bb = b
        while bb.count < a.count { bb.append(0) }
        for i in 0..<a.count where a[i] != bb[i] { return a[i] > bb[i] }
        return true
    }

    /// Raw configured key: the key passed to configure() in this process, else the key the
    /// native SDK persisted (UserDefaults "ai.dashlink.sdk.apiKey"). Read raw so a stale
    /// wrong-prefix value is reported by key.present.
    private func configuredRawAPIKey() -> String? {
        if let key = lastConfiguredKey, !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return key
        }
        return UserDefaults.standard.string(forKey: "ai.dashlink.sdk.apiKey")
    }

    private static func logResolved(_ method: String, _ link: PendingDynamicLink?) {
        guard let link else {
            BridgeLogger.info("\(method) finish: outcome=none match_type=none click_id=none")
            return
        }
        BridgeLogger.info(
            "\(method) finish: outcome=\(link.outcome ?? "none") match_type=\(link.matchType ?? "none") click_id=\(link.clickId ?? "none")"
        )
    }

    private static func map(_ link: PendingDynamicLink?) -> [String: Any]? {
        guard let link else { return nil }
        var out: [String: Any] = [
            "appUrl": link.appUrl?.absoluteString as Any,
            "destinationUrl": link.destinationUrl?.absoluteString as Any,
            "fallbackUrl": link.fallbackUrl?.absoluteString as Any,
            "clickId": link.clickId as Any,
            "isDeferred": link.isDeferred,
            "matchType": link.matchType as Any,
            "outcome": link.outcome as Any,
            "utmSource": link.utmSource as Any,
            "utmMedium": link.utmMedium as Any,
            "utmCampaign": link.utmCampaign as Any,
            "shortUrl": link.shortUrl?.absoluteString as Any,
        ]
        // Phase 1 (G1/G2) fields. Absent values are sent as null, params as {}.
        out["utmTerm"] = link.utmTerm ?? NSNull()
        out["utmContent"] = link.utmContent ?? NSNull()
        out["utmId"] = link.utmId ?? NSNull()
        out["isFirstOpen"] = link.isFirstOpen
        out["deepLinkValue"] = link.deepLinkValue ?? NSNull()
        out["params"] = link.params
        if let confidence = link.matchConfidence, confidence.isFinite {
            out["matchConfidence"] = confidence
        } else {
            out["matchConfidence"] = NSNull()
        }
        return out
    }
}
