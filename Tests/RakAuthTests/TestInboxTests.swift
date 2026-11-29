import Foundation
import RakAuthTesting
import Testing

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@Suite struct TestInboxTests {
  @Test func theCodeIsTheFirstRunOfSixToTenDigits() {
    #expect(signInCode(in: "Your code is 12345678. It expires in 1 hour.") == "12345678")
    #expect(signInCode(in: "© 2026 · code 654321") == "654321")
    #expect(signInCode(in: "Nothing here 12345 or 12345678901") == nil)
    #expect(signInCode(in: "Open https://x.test/verify?token=12345678&type=email or enter (87654321).") == "87654321")
  }

  @Test func aFileInboxIgnoresCodesFromBefore() async throws {
    let path = FileManager.default.temporaryDirectory.appendingPathComponent("code-\(UUID().uuidString)").path
    defer { try? FileManager.default.removeItem(atPath: path) }
    let inbox = FileTestInbox(path: path)
    #expect(try await inbox.newestCode(for: "person@example.test", since: .distantPast) == nil)
    try "87654321\n".write(toFile: path, atomically: true, encoding: .utf8)
    #expect(try await inbox.newestCode(for: "person@example.test", since: .distantPast) == "87654321")
    #expect(try await inbox.newestCode(for: "person@example.test", since: Date().addingTimeInterval(60)) == nil)
  }

  @Test func anAgentMailInboxReadsTheNewestMessageToTheAddress() async throws {
    let since = Date(timeIntervalSince1970: 1_800_000_000)
    let inbox = AgentMailTestInbox(inboxId: "inbox-id", apiKey: "key") { request in
      #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer key")
      let path = request.url!.path
      let body =
        path.hasSuffix("/messages")
        ? #"{"count":2,"messages":[{"message_id":"new","timestamp":"2027-01-15T08:00:10.000Z","to":["Person <person@example.test>"]},{"message_id":"old","timestamp":"2027-01-15T07:00:00Z","to":["person@example.test"]}]}"#
        : #"{"text":"Sign in with 24681357, or open the link."}"#
      #expect(path.hasSuffix("/inboxes/inbox-id/messages") || path.hasSuffix("/messages/new"))
      return (
        Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
      )
    }
    #expect(try await inbox.newestCode(for: "person@example.test", since: since) == "24681357")
  }
}
