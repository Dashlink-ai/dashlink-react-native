import Foundation
import os.log

/// Phase 2 (G3) bridge logging. Off ("none") by default. Lines go to os_log with
/// category `Dashlink`. The app log handler lives in JavaScript
/// (`Dashlink.setLogHandler`), delivered asynchronously and isolated (AC-G3-7).
enum BridgeLogger {
    enum Level: Int {
        case none = 0, error = 1, info = 2, debug = 3

        init(name: String?) {
            switch (name ?? "debug").trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            case "none": self = .none
            case "error": self = .error
            case "info": self = .info
            default: self = .debug
            }
        }
    }

    private static let lock = NSLock()
    private static var current: Level = .none
    private static let osLog = OSLog(subsystem: "ai.dashlink.rn", category: "Dashlink")

    static var level: Level {
        get { lock.lock(); defer { lock.unlock() }; return current }
        set { lock.lock(); current = newValue; lock.unlock() }
    }

    static func maskAPIKey(_ raw: String?) -> String {
        let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let prefix = "dlk_sdk_"
        guard trimmed.hasPrefix(prefix) else { return "<redacted>" }
        let suffix = trimmed.dropFirst(prefix.count)
        guard suffix.count > 4 else { return "<redacted>" }
        return prefix + suffix.prefix(4) + "..."
    }

    static func error(_ message: @autoclosure () -> String) { write(.error, message) }
    static func info(_ message: @autoclosure () -> String) { write(.info, message) }
    static func debug(_ message: @autoclosure () -> String) { write(.debug, message) }

    private static func write(_ eventLevel: Level, _ message: () -> String) {
        let current = level
        guard current != .none, eventLevel.rawValue <= current.rawValue else { return }
        let type: OSLogType = eventLevel == .error ? .error : (eventLevel == .info ? .info : .debug)
        os_log("%{public}@", log: osLog, type: type, message())
    }
}
