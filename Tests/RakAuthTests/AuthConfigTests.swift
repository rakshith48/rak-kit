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

  #if canImport(CryptoKit)
    @Test func thePKCEChallengeMatchesRFC7636() {
      #expect(
        AuthClient.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
          == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }
  #endif
}
