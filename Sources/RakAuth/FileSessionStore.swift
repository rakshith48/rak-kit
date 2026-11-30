import Foundation

/// The session as files in a directory: for an app and its extensions sharing an App Group
/// container, or wherever the Keychain isn't usable. Files are written atomically and, on
/// iPhone and Watch, readable after the first unlock. Elsewhere (a Mac or Linux tool) the
/// directory is created 0700 and the files 0600, so other users can't read the tokens. On Apple
/// platforms the directory is excluded from backups, so a device or computer backup never
/// carries a live refresh token.
public struct FileSessionStore: SessionStore {
  public let directory: URL

  public init(directory: URL) {
    self.directory = directory
  }

  public func load() throws -> AuthSession? { try read("session.json").map(AuthSession.decoded) }
  public func save(_ session: AuthSession?) throws { try write("session.json", session.map(AuthSession.encoded)) }
  public func loadVerifier() throws -> String? { try read("pkce-verifier").map { String(decoding: $0, as: UTF8.self) } }
  public func saveVerifier(_ verifier: String?) throws { try write("pkce-verifier", verifier.map { Data($0.utf8) }) }

  private func read(_ name: String) throws -> Data? {
    let url = directory.appendingPathComponent(name)
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    do { return try Data(contentsOf: url) } catch { throw AuthError(.storage, serverMessage: "read failed") }
  }

  private func write(_ name: String, _ data: Data?) throws {
    let url = directory.appendingPathComponent(name)
    do {
      guard let data else {
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        return
      }
      #if os(iOS) || os(watchOS) || os(visionOS)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      #else
        try FileManager.default.createDirectory(
          at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        try data.write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
      #endif
      #if canImport(Darwin)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        var folder = directory
        try folder.setResourceValues(excluded)
      #endif
    } catch {
      throw AuthError(.storage, serverMessage: "write failed")
    }
  }
}

#if canImport(Darwin)
  /// A `FileSessionStore` in an App Group container, so a share extension reads the same session.
  public struct AppGroupFileSessionStore: SessionStore {
    let files: FileSessionStore

    /// Throws `.storage` when the app isn't entitled to the group.
    public init(appGroup: String, directory: String = "RakAuth") throws {
      guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
        throw AuthError(.storage, serverMessage: "no container for the app group")
      }
      files = FileSessionStore(directory: container.appendingPathComponent(directory, isDirectory: true))
    }

    public func load() throws -> AuthSession? { try files.load() }
    public func save(_ session: AuthSession?) throws { try files.save(session) }
    public func loadVerifier() throws -> String? { try files.loadVerifier() }
    public func saveVerifier(_ verifier: String?) throws { try files.saveVerifier(verifier) }
  }
#endif
