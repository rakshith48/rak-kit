#if canImport(CryptoKit)
  import Testing

  @testable import RakAuth

  @Suite struct AppleSignInNonceTests {
    @Test func theHashIsSHA256HexOfTheRawNonce() {
      #expect(
        AppleSignInNonce(raw: "abc").hashed == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
      let nonce = AppleSignInNonce()
      #expect(nonce.raw.count == 43)
      #expect(nonce != AppleSignInNonce())
    }
  }
#endif
