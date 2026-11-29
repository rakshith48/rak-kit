import Foundation

#if canImport(CryptoKit)
  import CryptoKit
  import Foundation

  /// The nonce pair for Sign in with Apple: put `hashed` on the Apple request, then pass the
  /// identity token and `raw` to `AuthClient.signInWithApple(idToken:nonce:)`.
  public struct AppleSignInNonce: Hashable, Sendable {
    public let raw: String
    public let hashed: String

    public init() {
      var generator = SystemRandomNumberGenerator()
      let bytes = (0..<32).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
      self.init(raw: Data(bytes).base64URL)
    }

    init(raw: String) {
      self.raw = raw
      hashed = SHA256.hash(data: Data(raw.utf8)).map { String(format: "%02x", $0) }.joined()
    }
  }
#endif

extension Data {
  var base64URL: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
