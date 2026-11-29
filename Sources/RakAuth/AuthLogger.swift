import Foundation

#if canImport(os)
  import os
#endif

/// Where the client reports what happened. Messages never hold tokens, emails or codes, so an
/// app can forward errors to its crash reporter as they are.
public struct AuthLogger: Sendable {
  public enum Level: Sendable { case info, warning, error }

  let sink: @Sendable (Level, String, (any Error)?) -> Void

  public init(_ sink: @escaping @Sendable (Level, String, (any Error)?) -> Void) {
    self.sink = sink
  }

  public static let none = AuthLogger { _, _, _ in }

  #if canImport(os)
    /// The unified log, under the app's own subsystem and an `auth` category.
    public static func system(subsystem: String) -> AuthLogger {
      let logger = Logger(subsystem: subsystem, category: "auth")
      return AuthLogger { level, message, error in
        let detail = error.map { " (\(String(describing: $0)))" } ?? ""
        switch level {
        case .info: logger.info("\(message, privacy: .public)")
        case .warning: logger.warning("\(message, privacy: .public)\(detail, privacy: .public)")
        case .error: logger.error("\(message, privacy: .public)\(detail, privacy: .public)")
        }
      }
    }
  #endif

  public func info(_ message: String) { sink(.info, message, nil) }
  public func warning(_ message: String, _ error: (any Error)? = nil) { sink(.warning, message, error) }
  public func error(_ message: String, _ error: (any Error)? = nil) { sink(.error, message, error) }
}
