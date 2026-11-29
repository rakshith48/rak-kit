import Foundation

/// Where people sign in. The identity project can differ from the project that holds an app's
/// data: `AuthClient` talks only to `identityURL`, and `DataClient` sends its token to the data
/// project. The publishable (anon) key is public by design; never put a secret key here.
public struct AuthConfig: Hashable, Sendable {
  /// The identity project, `https://<ref>.supabase.co`.
  public var identityURL: URL
  /// That project's publishable or anon key.
  public var publishableKey: String
  /// The app's own callback for the emailed link, `<scheme>://<host>`, allow-listed in the
  /// identity project's redirect URLs.
  public var callback: URL
  /// How many digits a valid emailed code has (the project's OTP length is in this range).
  public var otpDigits: ClosedRange<Int>

  public init(identityURL: URL, publishableKey: String, callback: URL, otpDigits: ClosedRange<Int> = 6...10) {
    self.identityURL = identityURL
    self.publishableKey = publishableKey
    self.callback = callback
    self.otpDigits = otpDigits
  }

  /// From an app's Info.plist: `RakAuthIdentityURL`, `RakAuthPublishableKey` and
  /// `RakAuthCallback`, usually filled from an xcconfig. Nil when any is missing or empty, so a
  /// build without a backend can stay local.
  public static func fromBundle(_ bundle: Bundle = .main) -> AuthConfig? {
    func url(_ key: String) -> URL? {
      (bundle.object(forInfoDictionaryKey: key) as? String).flatMap(URL.init(string:)).flatMap {
        $0.scheme != nil && $0.host != nil ? $0 : nil
      }
    }
    guard let identityURL = url("RakAuthIdentityURL"), let callback = url("RakAuthCallback"),
      let key = bundle.object(forInfoDictionaryKey: "RakAuthPublishableKey") as? String, !key.isEmpty
    else { return nil }
    return AuthConfig(identityURL: identityURL, publishableKey: key, callback: callback)
  }
}

extension URL {
  /// `base` plus a path like `auth/v1/otp`, keeping any path the base already has.
  func endpoint(_ path: String, query: [URLQueryItem] = []) -> URL {
    var components = URLComponents(url: self, resolvingAgainstBaseURL: false)!
    let basePath = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
    components.path = basePath + "/" + path
    components.queryItems = query.isEmpty ? nil : query
    return components.url!
  }
}
