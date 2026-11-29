#if canImport(Security)
  import Foundation
  import Security

  /// The session and the link verifier as generic-password Keychain items, readable after the
  /// first unlock so background work can refresh. Item accounts are `supabase-session` and
  /// `pkce-verifier` under `service`, so an app that stored them under those names before
  /// adopting the kit keeps its people signed in.
  public struct KeychainSessionStore: SessionStore {
    public let service: String
    public let accessGroup: String?

    /// `accessGroup` shares the items with an extension in the same Keychain access group.
    public init(service: String, accessGroup: String? = nil) {
      self.service = service
      self.accessGroup = accessGroup
    }

    public func load() throws -> AuthSession? {
      try read("supabase-session").map(AuthSession.decoded)
    }

    public func save(_ session: AuthSession?) throws {
      try write("supabase-session", session.map(AuthSession.encoded))
    }

    public func loadVerifier() throws -> String? {
      try read("pkce-verifier").map { String(decoding: $0, as: UTF8.self) }
    }

    public func saveVerifier(_ verifier: String?) throws {
      try write("pkce-verifier", verifier.map { Data($0.utf8) })
    }

    private func query(_ account: String) -> [String: Any] {
      var query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
        kSecAttrAccount as String: account,
      ]
      if let accessGroup { query[kSecAttrAccessGroup as String] = accessGroup }
      return query
    }

    private func read(_ account: String) throws -> Data? {
      var item: CFTypeRef?
      var request = query(account)
      request[kSecReturnData as String] = true
      request[kSecMatchLimit as String] = kSecMatchLimitOne
      let status = SecItemCopyMatching(request as CFDictionary, &item)
      if status == errSecItemNotFound { return nil }
      guard status == errSecSuccess, let data = item as? Data else { throw Self.failure(status) }
      return data
    }

    private func write(_ account: String, _ data: Data?) throws {
      SecItemDelete(query(account) as CFDictionary)
      guard let data else { return }
      var item = query(account)
      item[kSecValueData as String] = data
      item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      let status = SecItemAdd(item as CFDictionary, nil)
      guard status == errSecSuccess else { throw Self.failure(status) }
    }

    static func failure(_ status: OSStatus) -> AuthError {
      AuthError(.storage, serverMessage: "keychain status \(status)")
    }
  }
#endif
