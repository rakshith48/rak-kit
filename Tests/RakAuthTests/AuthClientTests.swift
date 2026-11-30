import Foundation
@_spi(Testing) import RakAuth
import RakAuthTesting
import Synchronization
import Testing

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

@Suite struct AuthClientTests {
  let server = ScriptedTransport(people: [.init(email: "person@example.test", appleSubject: "apple-subject")])

  func client(_ store: any SessionStore = InMemorySessionStore()) throws -> AuthClient {
    try FakeAuth.client(server: server, store: store)
  }

  @Test func sendingACodeNeverCreatesAnAccount() async throws {
    try await client().sendCode(to: "  person@example.test ")
    let request = try #require(server.requests.last)
    #expect(request.path == "/auth/v1/otp")
    #expect(request.body["create_user"] == "false")
    #expect(request.body["email"] == "person@example.test")
    #expect(request.query["redirect_to"] == FakeAuth.callback.absoluteString)
    #expect(request.headers["apikey"] == "publishable-test-key")
    #expect(request.body["code_challenge_method"] == "s256")
    #expect(request.body["code_challenge"]?.count == 43)
  }

  @Test func anAddressTheProjectDoesntKnowIsNotInvited() async throws {
    let error = await #expect(throws: AuthError.self) { try await client().sendCode(to: "stranger@example.test") }
    #expect(error?.kind == .notInvited)
    #expect(error?.isRetryable == false)
  }

  @Test func aMalformedAddressFailsWithoutARequest() async throws {
    for address in ["", "no-at-sign", "a@b", "a@.test", "two words@example.test", "a@@example.test"] {
      let error = await #expect(throws: AuthError.self) { try await client().sendCode(to: address) }
      #expect(error?.kind == .invalidEmail, "\(address)")
    }
    #expect(server.requests.isEmpty)
  }

  @Test func theEmailedCodeSignsInAndIsKept() async throws {
    let store = InMemorySessionStore()
    let auth = try client(store)
    var states = await auth.state().makeAsyncIterator()
    #expect(await states.next() == .signedOut)
    try await auth.sendCode(to: "person@example.test")
    let code = try #require(server.lastCode(for: "person@example.test"))
    let spaced = String(code.prefix(4)) + " " + String(code.dropFirst(4))
    let session = try await auth.verify(code: spaced, email: "person@example.test")
    #expect(session.userId == server.person("person@example.test")?.id)
    #expect(try store.load() == session)
    #expect(await states.next() == .signedIn(userId: session.userId, email: "person@example.test"))
    #expect(try await self.client(store).currentSession()?.userId == session.userId, "restored after a relaunch")
  }

  @Test(arguments: [6, 8, 10]) func codesOfSixToTenDigitsSignIn(length: Int) async throws {
    server.codeLength = length
    let auth = try client()
    try await auth.sendCode(to: "person@example.test")
    let code = try #require(server.lastCode(for: "person@example.test"))
    #expect(code.count == length)
    let session = try await auth.verify(code: code, email: "person@example.test")
    #expect(session.userId == server.person("person@example.test")?.id)
  }

  @Test func aCodeLongerThanTenDigitsNeverReachesTheServer() async throws {
    let auth = try client()
    try await auth.sendCode(to: "person@example.test")
    let before = server.requests.count
    let long = await #expect(throws: AuthError.self) {
      try await auth.verify(code: "12345678901", email: "person@example.test")
    }
    #expect(long?.kind == .invalidCode)
    #expect(server.requests.count == before)
  }

  @Test func aWrongOrShortCodeIsRefused() async throws {
    let auth = try client()
    try await auth.sendCode(to: "person@example.test")
    let wrong = await #expect(throws: AuthError.self) {
      try await auth.verify(code: "00000000", email: "person@example.test")
    }
    #expect(wrong?.kind == .invalidCode)
    let before = server.requests.count
    let short = await #expect(throws: AuthError.self) {
      try await auth.verify(code: "123", email: "person@example.test")
    }
    #expect(short?.kind == .invalidCode)
    #expect(server.requests.count == before, "a short code never reaches the server")
  }

  @Test func theEmailedLinkSignsInAfterARelaunch() async throws {
    let store = InMemorySessionStore()
    try await client(store).sendCode(to: "person@example.test")
    let link = try #require(server.lastLink(for: "person@example.test", callback: FakeAuth.callback))

    let relaunched = try client(store)
    #expect(try await relaunched.handle(callback: link))
    #expect(await relaunched.currentSession()?.email == "person@example.test")
    #expect(try store.loadVerifier() == nil, "a link signs in once")
    let again = await #expect(throws: AuthError.self) { try await relaunched.handle(callback: link) }
    #expect(again?.kind == .linkForOtherDevice)
  }

  @Test func aLinkFromAnotherDeviceIsRefused() async throws {
    let error = await #expect(throws: AuthError.self) {
      try await client().handle(callback: URL(string: "rakkit-test://auth-callback?code=abc")!)
    }
    #expect(error?.kind == .linkForOtherDevice)
  }

  @Test func anExpiredLinkSaysSo() async throws {
    let url = URL(
      string: "rakkit-test://auth-callback#error=access_denied&error_code=otp_expired"
        + "&error_description=Email+link+is+invalid+or+has+expired")!
    let error = await #expect(throws: AuthError.self) { try await client().handle(callback: url) }
    #expect(error?.kind == .invalidCode)
  }

  @Test func otherURLsAreLeftToTheApp() async throws {
    let auth = try client()
    #expect(try await auth.handle(callback: URL(string: "rakkit-test://workout/123")!) == false)
    #expect(try await auth.handle(callback: URL(string: "https://example.test/auth-callback?code=a")!) == false)
    #expect(server.requests.isEmpty)
  }

  @Test func signInWithAppleNeedsAnAccount() async throws {
    let auth = try client()
    let session = try await auth.signInWithApple(idToken: "apple-subject", nonce: "raw")
    #expect(session.email == "person@example.test")
    #expect(server.requests.last?.body["nonce"] == "raw")
    let error = await #expect(throws: AuthError.self) {
      try await client().signInWithApple(idToken: "someone-else", nonce: "raw")
    }
    #expect(error?.kind == .notInvited)
  }

  @Test func aSignedInAccountLinksAppleOnce() async throws {
    server.add(.init(email: "relay@example.test"))
    let auth = try FakeAuth.client(server: server, signedInAs: "relay@example.test")
    #expect(await auth.currentSession()?.providers == ["email"])
    let linked = try await auth.linkApple(idToken: "relay-subject", nonce: "raw")
    #expect(linked.providers == ["email", "apple"])
    #expect(server.requests.last?.body["link_identity"] == "true")
    #expect(server.requests.last?.headers["authorization"]?.hasPrefix("Bearer access-") == true)
    let again = try await auth.linkApple(idToken: "relay-subject", nonce: "raw")
    #expect(again.providers == ["email", "apple"], "linking again succeeds with current providers")
    let taken = await #expect(throws: AuthError.self) {
      try await auth.linkApple(idToken: "apple-subject", nonce: "raw")
    }
    #expect(taken?.kind == .identityLinkedElsewhere)
    let session = try await client().signInWithApple(idToken: "relay-subject", nonce: "raw")
    #expect(session.email == "relay@example.test", "the linked Apple ID now signs in to the account")
  }

  @Test func aSignOutDuringALinkWins() async throws {
    server.add(.init(email: "relay@example.test"))
    let gate = GatedTransport(server, holding: "/auth/v1/token")
    let store = InMemorySessionStore()
    try store.save(server.issueSession(for: "relay@example.test"))
    let auth = AuthClient(config: FakeAuth.config(), store: store, transport: gate)
    let link = Task { try await auth.linkApple(idToken: "relay-subject", nonce: "raw") }
    await gate.waitUntilHeld()
    await auth.signOut()
    await gate.release()
    _ = await link.result
    #expect(await auth.currentSession() == nil)
    #expect(try store.load() == nil)
  }

  @Test func aLinkWithAnExpiringTokenRefreshesFirst() async throws {
    server.add(.init(email: "relay@example.test"))
    server.expiresIn = 30
    let auth = try FakeAuth.client(server: server, signedInAs: "relay@example.test")
    _ = try await auth.linkApple(idToken: "relay-subject", nonce: "raw")
    #expect(server.requests.map { $0.query["grant_type"] ?? $0.path } == ["refresh_token", "id_token"])
  }

  struct NotHere: Error {}

  @Test func aSignInTheAppRefusesIsNeverStoredOrSeen() async throws {
    let store = InMemorySessionStore()
    let checked = Mutex<[UUID]>([])
    let auth = AuthClient(
      config: FakeAuth.config(), store: store, transport: server,
      admit: { session in
        checked.withLock { $0.append(session.userId) }
        throw NotHere()
      })
    var states = await auth.sessionChanges().makeAsyncIterator()
    #expect(await states.next() == .some(nil))
    try await auth.sendCode(to: "person@example.test")
    let code = try #require(server.lastCode(for: "person@example.test"))
    await #expect(throws: NotHere.self) { try await auth.verify(code: code, email: "person@example.test") }
    #expect(checked.withLock { $0.count } == 1)
    #expect(await auth.currentSession() == nil)
    #expect(try store.load() == nil)
    #expect(server.requests.last?.path == "/auth/v1/logout", "the refused session is revoked")
    let next = Task { await states.next() }
    try await Task.sleep(for: .milliseconds(100))
    next.cancel()
    #expect(await next.value == nil, "no watcher saw a session")
  }

  @Test func anAdmittedSignInCountsAndRefreshesSkipTheCheck() async throws {
    let checks = Mutex(0)
    server.expiresIn = 30
    let auth = AuthClient(
      config: FakeAuth.config(), store: InMemorySessionStore(), transport: server,
      admit: { _ in checks.withLock { $0 += 1 } })
    try await auth.sendCode(to: "person@example.test")
    let code = try #require(server.lastCode(for: "person@example.test"))
    try await auth.verify(code: code, email: "person@example.test")
    _ = try await auth.validSession(forceRefresh: true)
    #expect(await auth.currentSession() != nil)
    #expect(checks.withLock { $0 } == 1)
  }

  @Test func aSignOutWhileTheCheckRunsWinsAndTheSessionIsRevoked() async throws {
    let store = InMemorySessionStore()
    let client = Mutex<AuthClient?>(nil)
    let checked = Mutex<String?>(nil)
    let auth = AuthClient(config: FakeAuth.config(), store: store, transport: server) { session in
      checked.withLock { $0 = session.accessToken }
      await client.withLock { $0 }?.signOut()
    }
    client.withLock { $0 = auth }
    try await auth.sendCode(to: "person@example.test")
    let code = try #require(server.lastCode(for: "person@example.test"))
    let error = await #expect(throws: AuthError.self) {
      try await auth.verify(code: code, email: "person@example.test")
    }
    #expect(error?.kind == .signedOut)
    #expect(await auth.currentSession() == nil)
    #expect(try store.load() == nil)
    let revoke = try #require(server.requests.last)
    #expect(revoke.path == "/auth/v1/logout")
    #expect(revoke.headers["authorization"] == "Bearer \(try #require(checked.withLock { $0 }))")
  }

  @Test func aRefusedSecondSignInLeavesTheFirstOne() async throws {
    server.add(.init(email: "other@example.test"))
    let store = InMemorySessionStore()
    try store.save(server.issueSession(for: "person@example.test"))
    let auth = AuthClient(
      config: FakeAuth.config(), store: store, transport: server,
      admit: { session in if session.email == "other@example.test" { throw NotHere() } })
    let first = try #require(await auth.currentSession())
    try await auth.sendCode(to: "other@example.test")
    let code = try #require(server.lastCode(for: "other@example.test"))
    await #expect(throws: NotHere.self) { try await auth.verify(code: code, email: "other@example.test") }
    #expect(await auth.currentSession() == first)
    #expect(try store.load() == first)
    #expect(server.requests.last?.headers["authorization"] != "Bearer \(first.accessToken)")
  }

  @Test func linkingAppleSkipsTheCheck() async throws {
    server.add(.init(email: "relay@example.test"))
    let store = InMemorySessionStore()
    try store.save(server.issueSession(for: "relay@example.test"))
    let checks = Mutex(0)
    let auth = AuthClient(
      config: FakeAuth.config(), store: store, transport: server, admit: { _ in checks.withLock { $0 += 1 } })
    _ = try await auth.linkApple(idToken: "relay-subject", nonce: "raw")
    #expect(checks.withLock { $0 } == 0)
  }

  @Test func linkingNeedsASignedInAccount() async throws {
    let error = await #expect(throws: AuthError.self) { try await client().linkApple(idToken: "x", nonce: "raw") }
    #expect(error?.kind == .signedOut)
    #expect(server.requests.isEmpty)
  }

  @Test func passwordSignInIsForTestAccounts() async throws {
    server.add(.init(email: "test@example.test", password: "secret"))
    let session = try await client().signInWithPassword(email: "test@example.test", password: "secret")
    #expect(session.email == "test@example.test")
    await #expect(throws: AuthError.self) {
      try await client().signInWithPassword(email: "test@example.test", password: "wrong")
    }
  }

  @Test func concurrentCallersShareOneRefresh() async throws {
    server.expiresIn = 30
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    let tokens = try await withThrowingTaskGroup(of: String?.self) { group in
      for _ in 0..<6 { group.addTask { try await auth.accessToken() } }
      return try await group.reduce(into: Set<String?>()) { $0.insert($1) }
    }
    #expect(tokens.count == 1)
    #expect(server.requests.filter { $0.query["grant_type"] == "refresh_token" }.count == 1)
  }

  @Test func aRevokedRefreshTokenSignsOut() async throws {
    server.expiresIn = 30
    let store = InMemorySessionStore()
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test", store: store)
    server.revokeAll()
    let error = await #expect(throws: AuthError.self) { try await auth.validSession() }
    #expect(error?.kind == .signedOut)
    #expect(await auth.currentSession() == nil)
    #expect(try store.load() == nil)
  }

  @Test func aTokenAnotherProcessRotatedIsAdopted() async throws {
    server.expiresIn = 30
    let store = InMemorySessionStore()
    let app = try FakeAuth.client(server: server, signedInAs: "person@example.test", store: store)
    let stale = try #require(await app.currentSession())
    let extensionProcess = try client(store)
    let rotated = try #require(try await extensionProcess.validSession())
    #expect(rotated.refreshToken != stale.refreshToken)
    let session = try #require(try await app.validSession())
    #expect(session.userId == stale.userId, "the app didn't sign out over the rotation")
  }

  @Test func aTransientRefreshFailureKeepsTheSession() async throws {
    server.expiresIn = 30
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    server.script("/auth/v1/token", .init(503, #"{"msg":"upstream"}"#))
    let error = await #expect(throws: AuthError.self) { try await auth.validSession() }
    #expect(error?.kind == .server(503))
    #expect(error?.isRetryable == true)
    #expect(await auth.currentSession() != nil)
    #expect(try await auth.validSession() != nil)
  }

  @Test func signingOutDuringARefreshStaysSignedOut() async throws {
    server.expiresIn = 30
    let gate = GatedTransport(server, holding: "/auth/v1/token")
    let store = InMemorySessionStore()
    try store.save(server.issueSession(for: "person@example.test"))
    let auth = AuthClient(config: FakeAuth.config(), store: store, transport: gate)
    let refresh = Task { try await auth.validSession() }
    await gate.waitUntilHeld()
    await auth.signOut()
    await gate.release()
    _ = await refresh.result
    #expect(await auth.currentSession() == nil)
    #expect(try store.load() == nil)
  }

  @Test func signingOutRevokesAndForgetsEvenOffline() async throws {
    let store = InMemorySessionStore()
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test", store: store)
    await auth.signOut()
    #expect(server.requests.last?.path == "/auth/v1/logout")
    #expect(server.requests.last?.query["scope"] == "local")
    #expect(try store.load() == nil)

    let offline = try FakeAuth.client(server: server, signedInAs: "person@example.test", store: store)
    server.online = false
    await offline.signOut()
    #expect(await offline.currentSession() == nil)
  }

  @Test func aRotationAnotherProcessMadeIsUsedWithoutRefreshingAgain() async throws {
    server.expiresIn = 30
    let store = InMemorySessionStore()
    let app = try FakeAuth.client(server: server, signedInAs: "person@example.test", store: store)
    _ = await app.currentSession()
    server.expiresIn = 3_600
    let rotated = try #require(try await client(store).validSession())
    let session = try #require(try await app.validSession())
    #expect(session.refreshToken == rotated.refreshToken)
    #expect(server.requests.filter { $0.query["grant_type"] == "refresh_token" }.count == 1)
  }

  @Test func aSignInDuringARefreshWins() async throws {
    server.expiresIn = 30
    let gate = GatedTransport(server, holding: "/auth/v1/token")
    let store = InMemorySessionStore()
    try store.save(server.issueSession(for: "person@example.test"))
    let auth = AuthClient(config: FakeAuth.config(), store: store, transport: gate)
    let refresh = Task { try await auth.validSession() }
    await gate.waitUntilHeld()
    try await auth.sendCode(to: "person@example.test")
    let signedIn = try await auth.verify(
      code: server.lastCode(for: "person@example.test")!, email: "person@example.test")
    await gate.release()
    let refreshed = try await refresh.value
    #expect(refreshed?.refreshToken == signedIn.refreshToken, "the late refresh adopted the newer sign-in")
    #expect(await auth.currentSession()?.refreshToken == signedIn.refreshToken)
  }

  @Test func aFailingStoreStillSignsInForThisLaunch() async throws {
    let auth = AuthClient(config: FakeAuth.config(), store: FailingStore(), transport: server)
    try await auth.sendCode(to: "person@example.test")
    let session = try await auth.verify(
      code: server.lastCode(for: "person@example.test")!, email: "person@example.test")
    #expect(await auth.currentSession() == session)
  }

  @Test func aRefreshAnsweredBySomethingElseKeepsTheSession() async throws {
    server.expiresIn = 30
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    server.script("/auth/v1/token", .init(404, "<html>captive portal</html>"))
    let error = await #expect(throws: AuthError.self) { try await auth.validSession() }
    #expect(error?.kind == .server(404))
    #expect(await auth.currentSession() != nil)
  }

  @Test func aRefusedCodeRequestKeepsTheEarlierLinkWorking() async throws {
    let store = InMemorySessionStore()
    let auth = try client(store)
    try await auth.sendCode(to: "person@example.test")
    let link = try #require(server.lastLink(for: "person@example.test", callback: FakeAuth.callback))
    server.script("/auth/v1/otp", .init(429, #"{"error_code":"over_email_send_rate_limit","msg":"rate limit"}"#))
    await #expect(throws: AuthError.self) { try await auth.sendCode(to: "person@example.test") }
    #expect(try await auth.handle(callback: link))
  }

  @Test func aLinkOpenedWithAnotherVerifierIsRefused() async throws {
    let store = InMemorySessionStore()
    let auth = try client(store)
    try await auth.sendCode(to: "person@example.test")
    let link = try #require(server.lastLink(for: "person@example.test", callback: FakeAuth.callback))
    try store.saveVerifier("not-the-verifier")
    let error = await #expect(throws: AuthError.self) { try await auth.handle(callback: link) }
    #expect(error?.kind == .invalidCode)
  }

  @Test func onlyALegacyJWTKeyRidesAsTheBearer() async throws {
    for (key, bearer) in [("sb_publishable_short", nil), ("eyJlegacy", "Bearer eyJlegacy")] {
      let config = AuthConfig(identityURL: FakeAuth.identityURL, publishableKey: key, callback: FakeAuth.callback)
      try await AuthClient(config: config, store: InMemorySessionStore(), transport: server)
        .sendCode(to: "person@example.test")
      #expect(server.requests.last?.headers["authorization"] == bearer, "\(key)")
      #expect(server.requests.last?.headers["apikey"] == key)
    }
  }

  @Test func aRejectedTokenIsReplacedOnceForEveryone() async throws {
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    let rejected = try #require(await auth.currentSession()?.accessToken)
    let first = try #require(try await auth.session(replacing: rejected))
    let second = try #require(try await auth.session(replacing: rejected))
    #expect(first.accessToken != rejected)
    #expect(second == first)
    #expect(server.requests.filter { $0.query["grant_type"] == "refresh_token" }.count == 1)
  }

  @Test func noNetworkIsOffline() async throws {
    server.online = false
    let error = await #expect(throws: AuthError.self) { try await client().sendCode(to: "person@example.test") }
    #expect(error?.kind == .offline)
    #expect(error?.isRetryable == true)
  }

  @Test func tooManyCodesIsRateLimited() async throws {
    server.script(
      "/auth/v1/otp",
      .init(429, #"{"code":429,"error_code":"over_email_send_rate_limit","msg":"email rate limit exceeded"}"#))
    let error = await #expect(throws: AuthError.self) { try await client().sendCode(to: "person@example.test") }
    #expect(error?.kind == .rateLimited)
  }
}

/// Loads nothing and refuses every session write, like a locked Keychain.
final class FailingStore: SessionStore {
  let verifier = Mutex<String?>(nil)
  func load() throws -> AuthSession? { nil }
  func save(_ session: AuthSession?) throws { throw AuthError(.storage) }
  func loadVerifier() throws -> String? { verifier.withLock { $0 } }
  func saveVerifier(_ verifier: String?) throws { self.verifier.withLock { $0 = verifier } }
}

/// Holds requests to one path until released, to interleave a sign-out with a refresh.
actor GatedTransport: HTTPTransport {
  let inner: ScriptedTransport
  let path: String
  private var held: CheckedContinuation<Void, Never>?
  private var arrived: CheckedContinuation<Void, Never>?

  init(_ inner: ScriptedTransport, holding path: String) {
    self.inner = inner
    self.path = path
  }

  nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    if request.url?.path == path { await hold() }
    return try await inner.send(request)
  }

  private func hold() async {
    await withCheckedContinuation { continuation in
      held = continuation
      arrived?.resume()
      arrived = nil
    }
  }

  func waitUntilHeld() async {
    if held != nil { return }
    await withCheckedContinuation { arrived = $0 }
  }

  func release() {
    held?.resume()
    held = nil
  }
}
