import Foundation
import Testing

@testable import RakAuth

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@Suite struct AuthErrorTests {
  @Test(arguments: [
    (
      400, #"{"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token: Refresh Token Not Found"}"#,
      AuthError.Kind.signedOut
    ),
    (403, #"{"error_code":"otp_expired","msg":"Token has expired or is invalid"}"#, .invalidCode),
    (422, #"{"error_code":"otp_disabled","msg":"Signups not allowed for otp"}"#, .notInvited),
    (422, #"{"error_code":"signup_disabled","msg":"Signups not allowed for this instance"}"#, .notInvited),
    (400, #"{"msg":"Signups not allowed for this instance"}"#, .notInvited),
    (429, #"{"error_code":"over_email_send_rate_limit","msg":"email rate limit exceeded"}"#, .rateLimited),
    (429, #"{"msg":"For security purposes, you can only request this after 30 seconds."}"#, .rateLimited),
    (400, #"{"error_code":"email_address_invalid","msg":"Email address is invalid"}"#, .invalidEmail),
    (400, #"{"error":"invalid_grant","error_description":"Token has expired or is invalid"}"#, .invalidCode),
    (
      422, #"{"error_code":"identity_already_exists","msg":"Identity is already linked to another user"}"#,
      .identityLinkedElsewhere
    ),
    (422, #"{"error_code":"identity_already_exists","msg":"Identity is already linked"}"#, .identityAlreadyLinked),
    (422, #"{"error_code":"identity_already_exists","msg":"Identity is linked elsewhere"}"#, .identityLinkedElsewhere),
    (422, #"{"msg":"Identity is already linked to another user"}"#, .identityLinkedElsewhere),
    (422, #"{"msg":"Identity is already linked"}"#, .identityAlreadyLinked),
    (500, #"{"msg":"Database error"}"#, .server(500)),
    (502, "<html>bad gateway</html>", .server(502)),
  ])
  func supabaseAnswersMapToKinds(status: Int, body: String, kind: AuthError.Kind) {
    #expect(AuthError.response(status: status, data: Data(body.utf8)).kind == kind)
  }

  @Test func serverFailuresRetryOnlyWhenTheyMightPass() {
    #expect(AuthError(.server(503)).isRetryable)
    #expect(AuthError(.server(429)).isRetryable)
    #expect(!AuthError(.server(400)).isRetryable)
    #expect(!AuthError(.notInvited).isRetryable)
    #expect(AuthError(.offline).isRetryable)
  }

  @Test func noNetworkIsOfflineAndOtherFailuresAreUnreachable() {
    #expect((AuthError.transport(URLError(.notConnectedToInternet)) as? AuthError)?.kind == .offline)
    #expect((AuthError.transport(URLError(.timedOut)) as? AuthError)?.kind == .unreachable)
    #expect((AuthError.transport(CocoaishError()) as? AuthError)?.kind == .unreachable)
    #expect(AuthError.transport(URLError(.cancelled)) is CancellationError)
    #expect(AuthError.transport(CancellationError()) is CancellationError)
  }

  struct CocoaishError: Error {}

  @Test func defaultCopyNamesNoApp() {
    let kinds: [AuthError.Kind] = [
      .offline, .unreachable, .invalidEmail, .invalidCode, .rateLimited, .notInvited, .linkForOtherDevice,
      .signedOut, .identityLinkedElsewhere, .identityAlreadyLinked, .storage, .unexpected, .server(500),
    ]
    for kind in kinds { #expect(!AuthError(kind).message.isEmpty) }
  }
}
