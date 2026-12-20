import Foundation
import Dashlink
import React

@objc(Dashlink)
final class DashlinkModule: NSObject {

    @objc static func requiresMainQueueSetup() -> Bool { true }

    @objc(configure:resolver:rejecter:)
    func configure(_ apiKey: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
        DynamicLinks.configure(apiKey: apiKey)
        resolve(nil)
    }

    @objc(setDynamicLinkHosts:resolver:rejecter:)
    func setDynamicLinkHosts(
        _ hosts: [String],
        resolve: RCTPromiseResolveBlock,
        reject: RCTPromiseRejectBlock
    ) {
        DynamicLinks.shared.dynamicLinkHosts = Set(hosts.map { $0.lowercased() })
        resolve(nil)
    }

    @objc(getDynamicLink:rejecter:)
    func getDynamicLink(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        DynamicLinks.shared.performDeferredCheckIfNeeded { link, error in
            if let error {
                reject("resolve", error.localizedDescription, error)
                return
            }
            resolve(Self.map(link))
        }
    }

    @objc(handleUniversalLink:resolver:rejecter:)
    func handleUniversalLink(_ urlString: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        guard let url = URL(string: urlString) else {
            reject("invalid_url", "url required", nil)
            return
        }
        DynamicLinks.shared.handleUniversalLink(url) { link, error in
            if let error {
                reject("resolve", error.localizedDescription, error)
                return
            }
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
