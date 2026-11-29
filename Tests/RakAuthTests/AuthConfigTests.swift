import Foundation
import Testing

@testable import RakAuth

@Suite struct AuthConfigTests {
  @Test func theIdentityURLMayHaveAPath() {
    let base = URL(string: "https://example.test/identity/")!
    #expect(base.endpoint("auth/v1/otp").absoluteString == "https://example.test/identity/auth/v1/otp")
    #expect(
      URL(string: "https://example.test")!.endpoint("auth/v1/token", query: [.init(name: "grant_type", value: "pkce")])
        .absoluteString == "https://example.test/auth/v1/token?grant_type=pkce")
  }
}
