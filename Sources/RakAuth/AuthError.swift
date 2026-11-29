import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// A failed auth or data call, as a kind an app maps to its own copy. `message` is plain
/// default copy that names no app, safe to show as is.
public struct AuthError: Error, Hashable, Sendable {
  public enum Kind: Hashable, Sendable {
    /// No network.
    case offline
    /// The network is up but the server couldn't be reached.
    case unreachable
    case invalidEmail
    /// The code is wrong, expired or already used (also an expired emailed link).
    case invalidCode
    case rateLimited
    /// Sign-up is closed and this person hasn't been added.
    case notInvited
    /// The emailed link was asked for on another device, or by an older request.
    case linkForOtherDevice
    /// No session, or the refresh token was revoked: sign in again.
    case signedOut
    /// Linking: this sign-in method already belongs to another account.
    case identityLinkedElsewhere
    /// Linking: this account already has this sign-in method.
    case identityAlreadyLinked
    /// The session couldn't be saved on or read from this device.
    case storage
    /// A 2xx answer in a shape this client doesn't understand.
    case unexpected
    /// Any other HTTP failure, with its status.
    case server(Int)
  }

  public var kind: Kind
  public var message: String
  public var isRetryable: Bool
  /// What the server said, when it said something (PostgREST's or Supabase Auth's message).
  public var serverMessage: String?

  public init(_ kind: Kind, message: String? = nil, serverMessage: String? = nil) {
    self.kind = kind
    self.message = message ?? Self.copy(kind)
    self.serverMessage = serverMessage
    switch kind {
    case .offline, .unreachable, .rateLimited, .storage, .unexpected: isRetryable = true
    case .server(let status): isRetryable = status >= 500 || status == 429 || status == 408
    default: isRetryable = false
    }
  }

  static func copy(_ kind: Kind) -> String {
    switch kind {
    case .offline: "You're offline. Check your connection and try again."
    case .unreachable: "The server couldn't be reached. Try again in a moment."
    case .invalidEmail: "That doesn't look like an email address."
    case .invalidCode: "That code is wrong or has expired. Ask for a new one."
    case .rateLimited: "Too many codes in a row. Wait a minute and try again."
    case .notInvited: "This email isn't invited yet. Ask the app's owner to add you."
    case .linkForOtherDevice: "That link was for another device or an older email. Ask for a new one."
    case .signedOut: "You were signed out. Sign in again."
    case .identityLinkedElsewhere: "That Apple ID is already linked to another account."
    case .identityAlreadyLinked: "Sign in with Apple is already linked to this account."
    case .storage: "Your sign-in couldn't be saved on this device."
    case .unexpected: "The server sent an unexpected answer. Try again."
    case .server(let status): "Something went wrong (\(status)). Try again."
    }
  }

  /// A transport failure: offline for the no-network codes, unreachable otherwise, and a
  /// cancelled request stays a `CancellationError`.
  static func transport(_ error: any Error) -> any Error {
    if error is AuthError || error is CancellationError { return error }
    if let url = error as? URLError {
      switch url.code {
      case .cancelled: return CancellationError()
      case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff:
        return AuthError(.offline)
      default: return AuthError(.unreachable)
      }
    }
    return AuthError(.unreachable)
  }

  /// A non-2xx answer from Supabase Auth or PostgREST, by its `error_code` first, then its text.
  static func response(status: Int, data: Data) -> AuthError {
    let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let code = object?["error_code"] as? String
    let text = (object?["msg"] ?? object?["error_description"] ?? object?["message"] ?? object?["error"]) as? String
    return classify(status: status, code: code, text: text)
  }

  static func classify(status: Int, code: String?, text: String?) -> AuthError {
    let lower = text?.lowercased() ?? ""
    let kind: Kind
    switch code {
    case "refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired",
      "bad_jwt", "no_authorization":
      kind = .signedOut
    case "otp_expired", "otp_invalid", "flow_state_expired", "flow_state_not_found", "bad_code_verifier":
      kind = .invalidCode
    case "over_email_send_rate_limit", "over_request_rate_limit", "over_sms_send_rate_limit":
      kind = .rateLimited
    case "signup_disabled", "otp_disabled", "user_not_found", "email_not_allowed":
      kind = .notInvited
    case "email_address_invalid":
      kind = .invalidEmail
    case "identity_already_exists":
      kind = lower.hasSuffix("is already linked") ? .identityAlreadyLinked : .identityLinkedElsewhere
    default:
      if lower.contains("signups not allowed") || lower.contains("signup is disabled") {
        kind = .notInvited
      } else if lower.contains("already linked to another user") {
        kind = .identityLinkedElsewhere
      } else if lower.contains("identity is already linked") {
        kind = .identityAlreadyLinked
      } else if status == 429 || lower.contains("rate limit") || lower.contains("security purposes") {
        kind = .rateLimited
      } else if lower.contains("refresh token") {
        kind = .signedOut
      } else if lower.contains("expired") || (lower.contains("invalid") && lower.contains("token")) {
        kind = .invalidCode
      } else {
        kind = .server(status)
      }
    }
    if case .server = kind { return AuthError(kind, message: text, serverMessage: text) }
    return AuthError(kind, serverMessage: text)
  }
}
