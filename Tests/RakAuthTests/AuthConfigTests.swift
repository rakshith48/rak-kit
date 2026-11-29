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

  @Test func thePKCEChallengeMatchesRFC7636() {
    #expect(
      PKCE.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  }

  @Test(arguments: [
    "", "abc", String(repeating: "a", count: 55), String(repeating: "b", count: 64),
    String(repeating: "c", count: 1_000),
  ])
  func thePortableSHA256MatchesThePlatformOne(input: String) {
    let hex = PKCE.portableSHA256(Array(input.utf8)).map { String($0, radix: 16) }.map { $0.count == 1 ? "0" + $0 : $0 }
      .joined()
    #expect(PKCE.sha256(Array(input.utf8)) == PKCE.portableSHA256(Array(input.utf8)))
    if input == "abc" { #expect(hex == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") }
    if input.isEmpty { #expect(hex == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") }
  }
}
