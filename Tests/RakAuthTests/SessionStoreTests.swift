import Foundation
import Testing

@testable import RakAuth

@Suite struct SessionStoreTests {
  let session = AuthSession(
    accessToken: "access", refreshToken: "refresh", expiresAt: Date(timeIntervalSince1970: 1_800_000_000.25),
    userId: UUID(uuidString: "6F1C2B8E-0D3A-4F7B-9C1E-2A4B6C8D0E1F")!, email: "person@example.test")

  @Test func filesKeepTheSessionAndTheVerifier() throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent("rakauth-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: directory) }
    let store = FileSessionStore(directory: directory)
    #expect(try store.load() == nil)
    try store.save(session)
    try store.saveVerifier("verifier")
    let reopened = FileSessionStore(directory: directory)
    #expect(try reopened.load() == session)
    #expect(try reopened.loadVerifier() == "verifier")
    #if !os(iOS) && !os(watchOS)
      let mode =
        try FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent("session.json").path)[
          .posixPermissions] as? Int
      #expect(mode == 0o600)
    #endif
    #if canImport(Darwin)
      let fresh = URL(fileURLWithPath: directory.path, isDirectory: true)
      #expect(try fresh.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    #endif
    try reopened.save(nil)
    try reopened.saveVerifier(nil)
    #expect(try store.load() == nil)
    #expect(try store.loadVerifier() == nil)
    try store.save(nil)
  }

  @Test func aSessionStoredByTempoBeforeTheKitStillReads() throws {
    let json = #"""
      {"accessToken":"a","email":"person@example.test","expiresAt":"2026-11-29T05:00:00.123Z",\#
      "refreshToken":"r","userId":"6F1C2B8E-0D3A-4F7B-9C1E-2A4B6C8D0E1F"}
      """#
    let decoded = try AuthSession.decoded(Data(json.utf8))
    #expect(decoded.refreshToken == "r")
    #expect(decoded.userId == session.userId)
    #expect(abs(decoded.expiresAt.timeIntervalSince1970 - 1_795_928_400.123) < 0.001)
  }

  @Test func providersRoundTripAndMayBeMissing() throws {
    var withProviders = session
    withProviders.providers = ["email", "apple"]
    #expect(try AuthSession.decoded(AuthSession.encoded(withProviders)).providers == ["email", "apple"])
    #expect(try AuthSession.decoded(AuthSession.encoded(session)).providers == nil)
  }

  @Test func aNumericExpiryStillReads() throws {
    let json =
      #"{"accessToken":"a","refreshToken":"r","expiresAt":786000000,"userId":"6F1C2B8E-0D3A-4F7B-9C1E-2A4B6C8D0E1F"}"#
    let decoded = try AuthSession.decoded(Data(json.utf8))
    #expect(decoded.expiresAt == Date(timeIntervalSinceReferenceDate: 786_000_000))
    #expect(decoded.email == nil)
  }

  @Test func aSessionRoundTripsWithMillisecondExpiry() throws {
    let decoded = try AuthSession.decoded(AuthSession.encoded(session))
    #expect(abs(decoded.expiresAt.timeIntervalSince(session.expiresAt)) < 0.001)
    #expect(decoded.accessToken == session.accessToken && decoded.email == session.email)
  }

  @Test func refreshIsDueAMinuteEarly() {
    #expect(!session.needsRefresh(at: session.expiresAt.addingTimeInterval(-61)))
    #expect(session.needsRefresh(at: session.expiresAt.addingTimeInterval(-59)))
  }
}
