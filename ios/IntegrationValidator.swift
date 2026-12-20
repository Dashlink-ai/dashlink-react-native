import Foundation

/// Phase 2 (G3) debug-only integration validator for the React Native bridge.
///
/// Mirrors the native Dashlink iOS `validateIntegration()` checks and check ids
/// (spec v3.1 section 5) and is implemented inside the bridge so it builds and
/// runs against the published Dashlink iOS 1.1.0 pod, which does not ship G3.
///
/// Probes run in parallel with a 5 s per-request timeout and a <= 10 s overall
/// budget. It only GETs `/.well-known/apple-app-site-association` and
/// `/_dl/validate`; it never calls a resolve or analytics endpoint.
final class RNIntegrationValidator {
    struct Check {
        let id: String
        let status: String
        let message: String
        let fix: String?

        var dictionary: [String: Any] {
            ["id": id, "status": status, "message": message, "fix": fix ?? NSNull()]
        }
    }

    static let perCheckTimeout: TimeInterval = 5.0
    static let totalTimeout: TimeInterval = 10.0
    static let defaultMissHost = "dshl.in"
    static let sdkVersion = "1.1.0"

    private let session: URLSession
    private let bundleIdentifier: () -> String?

    init(
        session: URLSession = .shared,
        bundleIdentifier: @escaping () -> String? = { Bundle.main.bundleIdentifier }
    ) {
        self.session = session
        self.bundleIdentifier = bundleIdentifier
    }

    private struct AASAResult {
        let reachable: Bool
        let matched: Bool
        let httpStatus: Int?
    }

    private struct ServerResult {
        let reachable: Bool
        let unsupportedByEdge: Bool
        let httpStatus: Int?
        let ok: Bool
        let organizationMatched: Bool
        let keyStatus: String?
        let domainIsDynamicLink: Bool
        let createEnabled: Bool?
        let probabilisticEnabled: Bool?
        let probabilisticWindowS: Int?
    }

    static func normalizedHosts(_ hosts: [String]) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for raw in hosts {
            var host = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            for prefix in ["https://", "http://"] where host.hasPrefix(prefix) {
                host = String(host.dropFirst(prefix.count))
            }
            if let slash = host.firstIndex(of: "/") { host = String(host[..<slash]) }
            if host.isEmpty || seen.contains(host) { continue }
            seen.insert(host)
            out.append(host)
        }
        return out.sorted()
    }

    func validate(rawAPIKey: String?, hosts: [String], completion: @escaping ([String: Any]) -> Void) {
        let normalizedHosts = Self.normalizedHosts(hosts)
        let bundleID = bundleIdentifier()
        BridgeLogger.info("validateIntegration start hosts=\(normalizedHosts.count)")

        // 1. key.present
        let trimmedKey = rawAPIKey?.trimmingCharacters(in: .whitespacesAndNewlines)
        let keyCheck: Check
        let hasValidPrefixKey: Bool
        if let trimmedKey, !trimmedKey.isEmpty {
            if trimmedKey.hasPrefix("dlk_sdk_"), trimmedKey.count > "dlk_sdk_".count {
                hasValidPrefixKey = true
                keyCheck = Check(id: "key.present", status: "PASS",
                                 message: "API key configured (\(BridgeLogger.maskAPIKey(trimmedKey))).", fix: nil)
            } else {
                hasValidPrefixKey = false
                keyCheck = Check(id: "key.present", status: "FAIL",
                                 message: "API key is missing the required dlk_sdk_ prefix.",
                                 fix: "Configure a Dynamic Link SDK key starting with dlk_sdk_ via Dashlink.configure(apiKey).")
            }
        } else {
            hasValidPrefixKey = false
            keyCheck = Check(id: "key.present", status: "FAIL", message: "API key is not configured.",
                             fix: "Call Dashlink.configure(apiKey) with your dlk_sdk_ API key.")
        }

        // 3. entitlement.associatedDomains (INFO only; iOS cannot read entitlements at runtime)
        let applinksList = normalizedHosts.isEmpty
            ? "applinks:<host>"
            : normalizedHosts.map { "applinks:\($0)" }.joined(separator: ", ")
        let entitlementCheck = Check(
            id: "entitlement.associatedDomains", status: "INFO",
            message: "Associated Domains entitlement cannot be read at runtime; verify \(applinksList) in Signing & Capabilities.",
            fix: "Verify \(applinksList) is listed under Signing & Capabilities > Associated Domains."
        )

        let probeHosts = normalizedHosts.isEmpty ? [Self.defaultMissHost] : normalizedHosts
        let lock = NSLock()
        var aasaResults: [String: AASAResult] = [:]
        var validateResults: [String: ServerResult] = [:]
        var completed = false
        let group = DispatchGroup()
        let workQueue = DispatchQueue(label: "ai.dashlink.rn.validate", attributes: .concurrent)

        let finishOnce: () -> Void = {
            lock.lock()
            if completed {
                lock.unlock()
                return
            }
            completed = true
            let finalAASA = aasaResults
            let finalValidate = validateResults
            lock.unlock()

            let checks = Self.buildChecks(
                keyCheck: keyCheck,
                entitlementCheck: entitlementCheck,
                normalizedHosts: normalizedHosts,
                probeHosts: probeHosts,
                bundleID: bundleID,
                hasKey: !(trimmedKey ?? "").isEmpty,
                hasValidPrefixKey: hasValidPrefixKey,
                aasaResults: finalAASA,
                validateResults: finalValidate
            )
            let passed = !checks.contains { $0.status == "FAIL" }
            let summary = checks.map { "\($0.id)=\($0.status)" }.joined(separator: " ")
            BridgeLogger.info("validateIntegration finish passed=\(passed) \(summary)")
            completion(["passed": passed, "checks": checks.map { $0.dictionary }])
        }

        if !normalizedHosts.isEmpty {
            for host in normalizedHosts {
                group.enter()
                fetchAASA(host: host, bundleID: bundleID) { result in
                    lock.lock(); aasaResults[host] = result; lock.unlock()
                    group.leave()
                }
            }
        } else if (trimmedKey ?? "").isEmpty {
            group.enter()
            fetchAASA(host: Self.defaultMissHost, bundleID: bundleID) { result in
                lock.lock(); aasaResults[Self.defaultMissHost] = result; lock.unlock()
                group.leave()
            }
        }

        // Missing or wrong-prefix key: never sent to the server; server.key stays "not run" (INFO) (AC-G3-3).
        if hasValidPrefixKey, let key = trimmedKey {
            for host in probeHosts {
                group.enter()
                fetchServerValidate(host: host, apiKey: key) { result in
                    lock.lock(); validateResults[host] = result; lock.unlock()
                    group.leave()
                }
            }
        }

        let deadlineItem = DispatchWorkItem { finishOnce() }
        workQueue.asyncAfter(deadline: .now() + Self.totalTimeout, execute: deadlineItem)
        group.notify(queue: workQueue) {
            deadlineItem.cancel()
            finishOnce()
        }
    }

    // MARK: - Probes

    private func makeRequest(host: String, path: String) -> URLRequest? {
        var comps = URLComponents()
        comps.scheme = "https"
        comps.host = host
        comps.path = path
        guard let url = comps.url else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("DashlinkReactNative/\(Self.sdkVersion)", forHTTPHeaderField: "User-Agent")
        request.timeoutInterval = Self.perCheckTimeout
        return request
    }

    private func fetchAASA(host: String, bundleID: String?, completion: @escaping (AASAResult) -> Void) {
        guard let request = makeRequest(host: host, path: "/.well-known/apple-app-site-association") else {
            completion(AASAResult(reachable: false, matched: false, httpStatus: nil))
            return
        }
        perform(request) { data, response, error in
            if error != nil {
                completion(AASAResult(reachable: false, matched: false, httpStatus: nil))
                return
            }
            let code = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200...299).contains(code), let data, !data.isEmpty else {
                completion(AASAResult(reachable: code > 0, matched: false, httpStatus: code))
                return
            }
            let matched = (bundleID?.isEmpty == false) ? Self.aasaContainsBundleID(data: data, bundleID: bundleID!) : false
            completion(AASAResult(reachable: true, matched: matched, httpStatus: code))
        }
    }

    private func fetchServerValidate(host: String, apiKey: String, completion: @escaping (ServerResult) -> Void) {
        func result(reachable: Bool, unsupported: Bool = false, code: Int?, json: [String: Any]? = nil) -> ServerResult {
            let prob = json?["probabilistic"] as? [String: Any]
            return ServerResult(
                reachable: reachable,
                unsupportedByEdge: unsupported,
                httpStatus: code,
                ok: Self.parseBool(json?["ok"]),
                organizationMatched: json?["organization_matched"] == nil ? true : Self.parseBool(json?["organization_matched"]),
                keyStatus: json?["key_status"] as? String,
                domainIsDynamicLink: Self.parseBool(json?["domain_is_dynamic_link"]),
                createEnabled: json?["create_enabled"] != nil ? Self.parseBool(json?["create_enabled"]) : nil,
                probabilisticEnabled: prob.map { Self.parseBool($0["enabled"]) },
                probabilisticWindowS: (prob?["window_s"] as? NSNumber)?.intValue
            )
        }
        guard var request = makeRequest(host: host, path: "/_dl/validate") else {
            completion(result(reachable: false, code: nil))
            return
        }
        request.setValue(apiKey, forHTTPHeaderField: "X-API-Key")
        perform(request) { data, response, error in
            if error != nil {
                completion(result(reachable: false, code: nil))
                return
            }
            let http = response as? HTTPURLResponse
            let code = http?.statusCode ?? 0
            let contentType = http?.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
            if code == 404 {
                let parsed = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
                let isValidateJSON = parsed != nil && (parsed?["ok"] != nil || parsed?["key_status"] != nil)
                if !contentType.contains("application/json") || !isValidateJSON {
                    completion(result(reachable: true, unsupported: true, code: code))
                    return
                }
            }
            guard (200...299).contains(code), let data,
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                completion(result(reachable: code > 0, code: code))
                return
            }
            completion(result(reachable: true, code: code, json: json))
        }
    }

    private func perform(_ request: URLRequest, completion: @escaping (Data?, URLResponse?, Error?) -> Void) {
        let lock = NSLock()
        var done = false
        let finish: (Data?, URLResponse?, Error?) -> Void = { data, response, error in
            lock.lock()
            if done { lock.unlock(); return }
            done = true
            lock.unlock()
            completion(data, response, error)
        }
        var timeoutWork: DispatchWorkItem?
        let task = session.dataTask(with: request) { data, response, error in
            timeoutWork?.cancel()
            finish(data, response, error)
        }
        let work = DispatchWorkItem {
            task.cancel()
            finish(nil, nil, URLError(.timedOut))
        }
        timeoutWork = work
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + Self.perCheckTimeout, execute: work)
        task.resume()
    }

    // MARK: - Report assembly

    private static func buildChecks(
        keyCheck: Check,
        entitlementCheck: Check,
        normalizedHosts: [String],
        probeHosts: [String],
        bundleID: String?,
        hasKey: Bool,
        hasValidPrefixKey: Bool,
        aasaResults: [String: AASAResult],
        validateResults: [String: ServerResult]
    ) -> [Check] {
        // 2. hosts.set ("enabled" means the server-side toggle)
        let serverCreateOrProb = validateResults.values.contains {
            ($0.createEnabled == true) || ($0.probabilisticEnabled == true)
        }
        let hostsCheck: Check
        if !normalizedHosts.isEmpty {
            hostsCheck = Check(id: "hosts.set", status: "PASS",
                               message: "Dynamic link hosts configured: \(normalizedHosts.joined(separator: ", ")).", fix: nil)
        } else if serverCreateOrProb {
            hostsCheck = Check(id: "hosts.set", status: "FAIL",
                               message: "No dynamic link hosts set while server-side create or probabilistic matching is enabled.",
                               fix: "Call Dashlink.setDynamicLinkHosts([...]) with your Dynamic Link domain(s).")
        } else {
            hostsCheck = Check(id: "hosts.set", status: "WARN",
                               message: "No dynamic link hosts set; any https URL with a path will be treated as a Dynamic Link.",
                               fix: "Call Dashlink.setDynamicLinkHosts([...]) with your Dynamic Link domain(s).")
        }

        return [
            keyCheck,
            hostsCheck,
            entitlementCheck,
            associationCheck(normalizedHosts: normalizedHosts, bundleID: bundleID, aasaResults: aasaResults),
            serverKeyCheck(probeHosts: probeHosts, hasKey: hasKey,
                           hasValidPrefixKey: hasValidPrefixKey, validateResults: validateResults),
            serverFeaturesCheck(validateResults: validateResults),
            networkCheck(probeHosts: probeHosts, aasaResults: aasaResults, validateResults: validateResults),
        ]
    }

    private static func associationCheck(normalizedHosts: [String], bundleID: String?, aasaResults: [String: AASAResult]) -> Check {
        guard !normalizedHosts.isEmpty else {
            return Check(id: "association.file", status: "WARN",
                         message: "No dynamic link hosts configured to verify apple-app-site-association.",
                         fix: "Call Dashlink.setDynamicLinkHosts([...]) with your Dynamic Link domain(s).")
        }
        guard let bundleID, !bundleID.isEmpty else {
            return Check(id: "association.file", status: "WARN",
                         message: "App bundle identifier is unavailable; cannot verify apple-app-site-association.",
                         fix: "Run validateIntegration() inside an app target with CFBundleIdentifier set.")
        }
        var missing: [String] = []
        var unreachable: [String] = []
        for host in normalizedHosts {
            guard let res = aasaResults[host] else { unreachable.append(host); continue }
            if !res.reachable {
                unreachable.append(host)
            } else if let status = res.httpStatus, status >= 500 {
                unreachable.append(host)
            } else if !res.matched {
                missing.append(host)
            }
        }
        if !missing.isEmpty {
            let list = missing.joined(separator: ", ")
            return Check(id: "association.file", status: "FAIL",
                         message: "apple-app-site-association on \(list) does not include bundle ID \(bundleID).",
                         fix: "Add your iOS Team ID and Bundle ID (\(bundleID)) for \(list) in the Dashlink dashboard.")
        }
        if !unreachable.isEmpty {
            let list = unreachable.joined(separator: ", ")
            return Check(id: "association.file", status: "WARN",
                         message: "Could not reach apple-app-site-association on \(list).",
                         fix: "Check network connectivity and ensure https://\(unreachable[0])/.well-known/apple-app-site-association is reachable.")
        }
        return Check(id: "association.file", status: "PASS",
                     message: "apple-app-site-association includes bundle ID \(bundleID) on \(normalizedHosts.joined(separator: ", ")).",
                     fix: nil)
    }

    private static func serverKeyCheck(
        probeHosts: [String],
        hasKey: Bool,
        hasValidPrefixKey: Bool,
        validateResults: [String: ServerResult]
    ) -> Check {
        // Missing or wrong-prefix key: not run. key.present is the only FAIL for this fault (AC-G3-3).
        guard hasKey, hasValidPrefixKey else {
            return Check(id: "server.key", status: "INFO", message: "Not run — fix key.present",
                         fix: "Call Dashlink.configure(apiKey) with your dlk_sdk_ API key.")
        }
        var unsupported: [String] = []
        var unreachable: [String] = []
        for host in probeHosts {
            guard let res = validateResults[host] else { unreachable.append(host); continue }
            if res.unsupportedByEdge { unsupported.append(host); continue }
            if !res.reachable { unreachable.append(host); continue }
            if let code = res.httpStatus, code == 401 || code == 403 {
                return Check(id: "server.key", status: "FAIL", message: "API key was rejected by \(host) (HTTP \(code)).",
                             fix: "Verify your dlk_sdk_ API key is active and belongs to the organization that owns \(host).")
            }
            if let code = res.httpStatus, !(200...299).contains(code) { unreachable.append(host); continue }
            if !res.organizationMatched {
                return Check(id: "server.key", status: "FAIL", message: "API key organization does not match host \(host).",
                             fix: "Use a dlk_sdk_ API key from the organization that owns \(host).")
            }
            if (res.keyStatus ?? "").lowercased() != "active" {
                return Check(id: "server.key", status: "FAIL", message: "API key status is '\(res.keyStatus ?? "inactive")' on \(host).",
                             fix: "Activate or generate a new dlk_sdk_ API key in the Dashlink dashboard.")
            }
            if !res.domainIsDynamicLink {
                return Check(id: "server.key", status: "FAIL", message: "Domain \(host) is not configured as a Dynamic Link domain.",
                             fix: "Enable App Dynamic Links for \(host) in the Dashlink dashboard.")
            }
            if !res.ok {
                return Check(id: "server.key", status: "FAIL", message: "Server validation returned ok=false for \(host).",
                             fix: "Verify your API key and Dynamic Link domain configuration for \(host).")
            }
        }
        if !unsupported.isEmpty && unsupported.count == probeHosts.count {
            return Check(id: "server.key", status: "INFO",
                         message: "Server validation endpoint /_dl/validate is unsupported by edge (HTTP 404).",
                         fix: "Deploy an edge build that supports GET /_dl/validate.")
        }
        if !unreachable.isEmpty {
            let list = unreachable.joined(separator: ", ")
            return Check(id: "server.key", status: "WARN", message: "Could not complete /_dl/validate on \(list).",
                         fix: "Check network connectivity and edge health for \(list).")
        }
        return Check(id: "server.key", status: "PASS",
                     message: "API key is active and matched to organization for all \(probeHosts.count) host(s).", fix: nil)
    }

    private static func serverFeaturesCheck(validateResults: [String: ServerResult]) -> Check {
        let withFeatures = validateResults.values.filter { $0.createEnabled != nil || $0.probabilisticEnabled != nil }
        guard !withFeatures.isEmpty else {
            return Check(id: "server.features", status: "INFO",
                         message: "Server feature flags unavailable (/_dl/validate unsupported, unreachable, or not run).",
                         fix: "Ensure your Dynamic Link host is reachable and running an edge version that supports /_dl/validate.")
        }
        let create = withFeatures.contains { $0.createEnabled == true }
        let prob = withFeatures.contains { $0.probabilisticEnabled == true }
        let window = withFeatures.compactMap { $0.probabilisticWindowS }.first.map { ", window_s=\($0)" } ?? ""
        return Check(id: "server.features", status: "INFO",
                     message: "create_enabled=\(create), probabilistic.enabled=\(prob)\(window)",
                     fix: "Configure SDK link creation and probabilistic matching in the Dashlink dashboard.")
    }

    private static func networkCheck(probeHosts: [String], aasaResults: [String: AASAResult], validateResults: [String: ServerResult]) -> Check {
        var unreachable: [String] = []
        for host in probeHosts {
            let aasaOK = aasaResults[host]?.reachable ?? false
            let valOK = validateResults[host]?.reachable ?? false
            // No AASA probe is made when hosts are configured... both maps empty means no probe ran for the host.
            if !aasaOK && !valOK { unreachable.append(host) }
        }
        if !unreachable.isEmpty {
            let list = unreachable.joined(separator: ", ")
            return Check(id: "network", status: "WARN", message: "Host unreachable within timeout: \(list).",
                         fix: "Check internet connectivity, DNS, and TLS for \(list).")
        }
        return Check(id: "network", status: "PASS", message: "Host reachable: \(probeHosts.joined(separator: ", ")).", fix: nil)
    }

    // MARK: - Parsing

    static func parseBool(_ value: Any?) -> Bool {
        if let b = value as? Bool { return b }
        if let n = value as? NSNumber { return n.boolValue }
        if let s = value as? String { return ["true", "1", "yes"].contains(s.lowercased()) }
        return false
    }

    static func aasaContainsBundleID(data: Data, bundleID: String) -> Bool {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let applinks = root["applinks"] as? [String: Any],
              let details = applinks["details"] as? [[String: Any]] else {
            return false
        }
        for entry in details {
            if let appID = entry["appID"] as? String, appIDMatchesBundleID(appID, bundleID: bundleID) { return true }
            if let appIDs = entry["appIDs"] as? [String] {
                for appID in appIDs where appIDMatchesBundleID(appID, bundleID: bundleID) { return true }
            }
        }
        return false
    }

    static func appIDMatchesBundleID(_ appID: String, bundleID: String) -> Bool {
        if appID == bundleID { return true }
        guard let dot = appID.firstIndex(of: ".") else { return false }
        return appID[appID.index(after: dot)...] == bundleID
    }
}
