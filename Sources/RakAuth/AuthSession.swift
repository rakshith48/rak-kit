import Foundation
import Synchronization

/// A signed-in session. Keep it in a `SessionStore`; never log it or send it to another device.
public struct AuthSession: Hashable, Codable, Sendable {
  public var accessToken: String
  public var refreshToken: String
  public var expiresAt: Date
  public var userId: UUID
  public var email: String?
  /// How the account can sign in (`email`, `apple`) as of this session; nil in a session stored
  /// before it was kept.
  public var providers: [String]?

  public init(
    accessToken: String, refreshToken: String, expiresAt: Date, userId: UUID, email: String?,
    providers: [String]? = nil
  ) {
    self.accessToken = accessToken
    self.refreshToken = refreshToken
    self.expiresAt = expiresAt
    self.userId = userId
    self.email = email
    self.providers = providers
  }

  /// Refresh a minute early so a request never goes out with a token that expires in flight.
  public func needsRefresh(at date: Date) -> Bool { expiresAt.timeIntervalSince(date) < 60 }

  enum CodingKeys: String, CodingKey { case accessToken, refreshToken, expiresAt, userId, email, providers }

  /// `expiresAt` is stored as ISO 8601 text; a number (Foundation's default date encoding) also
  /// reads, so a session written by an earlier app version restores.
  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    accessToken = try container.decode(String.self, forKey: .accessToken)
    refreshToken = try container.decode(String.self, forKey: .refreshToken)
    userId = try container.decode(UUID.self, forKey: .userId)
    email = try container.decodeIfPresent(String.self, forKey: .email)
    providers = try container.decodeIfPresent([String].self, forKey: .providers)
    if let text = try? container.decode(String.self, forKey: .expiresAt) {
      guard let date = Self.date(text) else {
        throw DecodingError.dataCorruptedError(
          forKey: .expiresAt, in: container, debugDescription: "not an ISO 8601 date")
      }
      expiresAt = date
    } else {
      expiresAt = Date(timeIntervalSinceReferenceDate: try container.decode(Double.self, forKey: .expiresAt))
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(accessToken, forKey: .accessToken)
    try container.encode(refreshToken, forKey: .refreshToken)
    try container.encode(userId, forKey: .userId)
    try container.encodeIfPresent(email, forKey: .email)
    try container.encodeIfPresent(providers, forKey: .providers)
    try container.encode(expiresAt.formatted(Self.iso), forKey: .expiresAt)
  }

  static let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
  static func date(_ text: String) -> Date? { (try? iso.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text)) }

  static func encoded(_ session: AuthSession) throws -> Data {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return try encoder.encode(session)
  }

  static func decoded(_ data: Data) throws -> AuthSession { try JSONDecoder().decode(AuthSession.self, from: data) }
}

/// Who is signed in.
public enum AuthState: Hashable, Sendable {
  /// The build has no identity project configured (apps use this; the client never reports it).
  case unavailable
  case signedOut
  case signedIn(userId: UUID, email: String?)
}

/// Where the session is kept between launches, with the PKCE verifier of an emailed link that
/// hasn't been opened yet (the app may be relaunched before the link is tapped).
public protocol SessionStore: Sendable {
  func load() throws -> AuthSession?
  func save(_ session: AuthSession?) throws
  func loadVerifier() throws -> String?
  func saveVerifier(_ verifier: String?) throws
}

public final class InMemorySessionStore: SessionStore {
  private let session: Mutex<AuthSession?>
  private let verifier = Mutex<String?>(nil)

  public init(_ session: AuthSession? = nil) {
    self.session = Mutex(session)
  }

  public func load() throws -> AuthSession? { session.withLock { $0 } }
  public func save(_ session: AuthSession?) throws { self.session.withLock { $0 = session } }
  public func loadVerifier() throws -> String? { verifier.withLock { $0 } }
  public func saveVerifier(_ verifier: String?) throws { self.verifier.withLock { $0 = verifier } }
}
