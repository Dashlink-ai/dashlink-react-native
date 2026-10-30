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

    private static func map(_ link: PendingDynamicLink?) -> [String: Any]? {
        guard let link else { return nil }
        return [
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
    }
}
