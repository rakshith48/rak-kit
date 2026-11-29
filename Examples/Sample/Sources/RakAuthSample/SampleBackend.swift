import Foundation
import RakAuth
import RakAuthTesting

/// One identity project for sign-in, one data project for the app's tables.
public struct SampleBackend: Sendable {
  public let auth: AuthClient
  public let data: DataClient

  public struct Profile: Decodable, Sendable {
    public var displayName: String?
  }

  public init(config: AuthConfig, dataURL: URL, dataKey: String, store: any SessionStore) {
    #if canImport(os)
      let logger = AuthLogger.system(subsystem: "com.example.rakauth-sample")
    #else
      let logger = AuthLogger.none
    #endif
    auth = AuthClient(config: config, store: store, logger: logger)
    data = DataClient(dataURL: dataURL, publishableKey: dataKey, auth: auth)
  }

  /// From Info.plist (`RakAuthIdentityURL`, `RakAuthPublishableKey`, `RakAuthCallback`), with the
  /// data project the same as the identity project. Nil in a build without a backend.
  public static func live(bundle: Bundle = .main) -> SampleBackend? {
    guard let config = AuthConfig.fromBundle(bundle) else { return nil }
    #if canImport(Security)
      let store: any SessionStore = KeychainSessionStore(service: "com.example.rakauth-sample.auth")
    #else
      let store: any SessionStore = InMemorySessionStore()
    #endif
    return SampleBackend(
      config: config, dataURL: config.identityURL, dataKey: config.publishableKey, store: store)
  }

  /// A signed-in backend over the in-memory fake, for previews and UI tests.
  public static func preview() throws -> SampleBackend {
    let server = ScriptedTransport()
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    return SampleBackend(auth: auth, data: DataClient(dataURL: FakeAuth.identityURL, publishableKey: "key", auth: auth))
  }

  init(auth: AuthClient, data: DataClient) {
    self.auth = auth
    self.data = data
  }

  public func profile() async throws -> Profile {
    try await data.rpc("my_profile", [String: String](), as: Profile.self)
  }
}
