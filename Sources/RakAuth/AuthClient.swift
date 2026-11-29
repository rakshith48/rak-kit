import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Supabase Auth over plain HTTP: emailed codes and links, Sign in with Apple, refresh and
/// sign-out against the identity project. No SDK, so it runs on iPhone, Watch, the Mac and
/// Linux CI. It never creates accounts: sign-up is closed, and a person exists only once they've
/// been added to the identity project.
///
/// Sign-in never relies on the project's Site URL: the email carries a one-time code, and its
/// link names the app's own callback explicitly.
public actor AuthClient {
  public nonisolated let config: AuthConfig
  public nonisolated let logger: AuthLogger
  private let transport: any HTTPTransport
  private let store: any SessionStore
  private let now: @Sendable () -> Date
  private var cached: AuthSession??
  private var refreshing: (id: UUID, task: Task<AuthSession, any Error>)?
  /// Bumped by every sign-in and sign-out, so a refresh that finishes afterwards can't
  /// overwrite the newer state.
  private var generation = 0
  private var watchers: [UUID: AsyncStream<AuthSession?>.Continuation] = [:]
  private let admit: (@Sendable (AuthSession) async throws -> Void)?

  /// `admit` checks every new sign-in before it counts, for an app with its own allow-list (say,
  /// the data project must have this person). It runs before the session is stored or
  /// published, so nothing sees a refused one; a throw revokes the session on the server (best
  /// effort) and is rethrown from the sign-in call. Refreshes and `linkApple` don't run it.
  ///
  /// - The session isn't this client's yet, so `DataClient` and `accessToken()` still answer
  ///   for the previous one: call the data project with `session.accessToken` yourself.
  /// - Throw only for a real refusal. The emailed code or link is spent either way, so a check
  ///   that fails for being offline should let the sign-in through and check again later.
  /// - Throw an `AuthError` (say `.notInvited` with your own message) for `RakSignInView` to
  ///   show it; any other error reads as an unexpected answer there.
  public init(
    config: AuthConfig, store: any SessionStore, transport: any HTTPTransport = URLSessionTransport(),
    logger: AuthLogger = .none, admit: (@Sendable (AuthSession) async throws -> Void)? = nil,
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.config = config
    self.store = store
    self.transport = transport
    self.logger = logger
    self.now = now
    self.admit = admit
  }

  // MARK: Session

  /// The stored session, without refreshing it.
  public func currentSession() -> AuthSession? {
    if let cached { return cached }
    do {
      let loaded = try store.load()
      cached = .some(loaded)
      return loaded
    } catch {
      // a locked or failing store: try again next time rather than caching "signed out"
      logger.error("session couldn't be read", error)
      return nil
    }
  }

  /// The session now and after every sign-in, refresh or sign-out.
  public func sessionChanges() -> AsyncStream<AuthSession?> {
    let (stream, continuation) = AsyncStream<AuthSession?>.makeStream(bufferingPolicy: .bufferingNewest(1))
    let id = UUID()
    continuation.yield(currentSession())
    watchers[id] = continuation
    continuation.onTermination = { [weak self] _ in Task { await self?.removeWatcher(id) } }
    return stream
  }

  /// Who is signed in, now and after every change (a refresh that keeps the same person yields
  /// the same state again).
  public func state() -> AsyncStream<AuthState> {
    let sessions = sessionChanges()
    return AsyncStream { continuation in
      let task = Task {
        for await session in sessions {
          continuation.yield(session.map { .signedIn(userId: $0.userId, email: $0.email) } ?? .signedOut)
        }
        continuation.finish()
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  private func removeWatcher(_ id: UUID) { watchers[id] = nil }

  /// Sets the session in memory and tells every watcher.
  private func publish(_ session: AuthSession?) {
    cached = .some(session)
    for continuation in watchers.values { continuation.yield(session) }
  }

  /// Keeps the session in memory first, so a rotated refresh token survives a failing store
  /// write for the life of the process. A failed write is logged, not thrown: the person is
  /// signed in now and would only be asked again after a relaunch.
  private func keep(_ session: AuthSession?) {
    publish(session)
    do { try store.save(session) } catch { logger.error("session couldn't be saved", error) }
  }

  /// A session with a live access token, refreshed when it's about to expire. Nil when signed
  /// out. Throws `.signedOut` when the identity project refused the refresh token; any other
  /// failure leaves the session in place for a later try.
  public func validSession(forceRefresh: Bool = false) async throws -> AuthSession? {
    guard var session = currentSession() else { return nil }
    guard forceRefresh || session.needsRefresh(at: now()) else { return session }
    // another process (an extension, a background refresh) may have rotated the token already
    if let stored = try? store.load(), stored.refreshToken != session.refreshToken {
      publish(stored)
      session = stored
      if !forceRefresh, !stored.needsRefresh(at: now()) { return stored }
    }
    return try await refresh(session)
  }

  /// A live access token for any data client (`DataClient`, an SDK's access-token hook). Nil
  /// when signed out.
  public func accessToken(forceRefresh: Bool = false) async throws -> String? {
    try await validSession(forceRefresh: forceRefresh)?.accessToken
  }

  /// A session to retry with after a data project rejected `rejected`: the current one when it
  /// has already moved on (another caller refreshed), else a forced refresh. Many callers
  /// rejected at once share one refresh.
  public func session(replacing rejected: String) async throws -> AuthSession? {
    guard let session = currentSession() else { return nil }
    if session.accessToken != rejected { return session }
    return try await validSession(forceRefresh: true)
  }

  private func refresh(_ session: AuthSession) async throws -> AuthSession {
    if let refreshing { return try await refreshing.task.value }
    let started = generation
    let task = Task { () throws -> AuthSession in
      do {
        return try await signIn(
          "token", grant: "refresh_token", body: ["refresh_token": session.refreshToken], generation: started)
      } catch let error as AuthError where error.kind == .signedOut {
        // the token was used or revoked: adopt one another process stored, else sign out
        if let stored = try? store.load(), stored.refreshToken != session.refreshToken {
          publish(stored)
          return stored
        }
        if generation == started {
          logger.warning("refresh refused; signing out", error)
          keep(nil)
        }
        throw AuthError(.signedOut)
      } catch is CancellationError {
        throw generation == started ? CancellationError() : AuthError(.signedOut)
      }
    }
    let id = UUID()
    refreshing = (id, task)
    defer { if refreshing?.id == id { refreshing = nil } }
    return try await task.value
  }

  // MARK: Sign-in

  /// Emails a one-time code and a sign-in link to someone who already has an account. The code
  /// needs `{{ .Token }}` in the email template; the link opens `config.callback` with a PKCE
  /// code that `handle(callback:)` turns into a session. Throws `.notInvited` for an address
  /// the identity project doesn't know.
  public func sendCode(to email: String) async throws {
    let address = try Self.validated(email)
    var body: [String: any Sendable] = ["email": address, "create_user": false]
    let verifier = PKCE.verifier()
    body["code_challenge"] = PKCE.challenge(for: verifier)
    body["code_challenge_method"] = "s256"
    _ = try await post(
      "otp", query: [URLQueryItem(name: "redirect_to", value: config.callback.absoluteString)], body: body)
    // only now: a refused request must not spoil the link of an earlier, still valid email
    try store.saveVerifier(verifier)
  }

  /// Signs in with the emailed code. ASCII digits are kept and everything else (spaces,
  /// dashes) dropped; the count must be in `config.otpDigits`.
  @discardableResult
  public func verify(code: String, email: String) async throws -> AuthSession {
    let digits = code.filter { $0.isASCII && $0.isNumber }
    guard config.otpDigits.contains(digits.count) else {
      throw AuthError(.invalidCode, message: "Enter the code from the email.")
    }
    let body: [String: any Sendable] = ["type": "email", "email": try Self.validated(email), "token": digits]
    return try await signIn("verify", body: body)
  }

  /// Signs in from the emailed link's callback (`<callback>?code=…`). False when `url` isn't
  /// this app's callback, so an app can try its other URL handlers.
  @discardableResult
  public func handle(callback url: URL) async throws -> Bool {
    guard url.scheme?.lowercased() == config.callback.scheme?.lowercased(), url.host == config.callback.host,
      url.path == config.callback.path
    else { return false }
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let fragment = URLComponents(string: "?" + (url.fragment ?? ""))?.queryItems ?? []
    func value(_ name: String) -> String? { (items + fragment).first { $0.name == name }?.value }
    if let description = value("error_description") ?? value("error") {
      let error = AuthError.classify(status: 400, code: value("error_code"), text: description)
      logger.warning("emailed link refused", error)
      throw error
    }
    guard let code = value("code"), let verifier = try store.loadVerifier() else {
      throw AuthError(.linkForOtherDevice)
    }
    try await signIn("token", grant: "pkce", body: ["auth_code": code, "code_verifier": verifier])
    try? store.saveVerifier(nil)
    return true
  }

  /// Sign in with Apple's identity token. `nonce` is the raw nonce whose SHA-256 went to Apple
  /// (see `AppleSignInNonce`). Throws `.notInvited` when the Apple ID has no account; a
  /// private-relay address only matches an account that was added with that relay address.
  @discardableResult
  public func signInWithApple(idToken: String, nonce: String) async throws -> AuthSession {
    try await signIn("token", grant: "id_token", body: ["provider": "apple", "id_token": idToken, "nonce": nonce])
  }

  /// Adds Sign in with Apple to the signed-in account, so an Apple ID whose address differs from
  /// the account's (Hide My Email) signs in to it from then on. The server answers with a new
  /// session, which replaces the stored one; the earlier session lapses on the server's schedule.
  /// Linking an Apple ID this account already has succeeds with a refreshed session. Throws
  /// `.signedOut` when nobody is signed in (or someone signs out meanwhile), and
  /// `.identityLinkedElsewhere` when the Apple ID belongs to another account.
  @discardableResult
  public func linkApple(idToken: String, nonce: String) async throws -> AuthSession {
    let body: [String: any Sendable] = [
      "provider": "apple", "id_token": idToken, "nonce": nonce, "link_identity": true,
    ]
    for attempt in 0..<2 {
      guard let session = try await validSession(forceRefresh: attempt > 0) else { throw AuthError(.signedOut) }
      let started = generation
      do {
        return try await signIn(
          "token", grant: "id_token", body: body, bearer: session.accessToken, generation: started)
      } catch let error as AuthError where error.kind == .identityAlreadyLinked {
        // linked already (perhaps by a try whose answer was lost): pick up the current providers
        guard let refreshed = try await validSession(forceRefresh: true) else { throw AuthError(.signedOut) }
        return refreshed
      } catch let error as AuthError where error.kind == .signedOut && generation == started && attempt == 0 {
        // the server refused the access token while the session still stands: refresh, once
        continue
      }
    }
    throw AuthError(.signedOut)
  }

  /// Password sign-in, for integration tests and UI-test launches with a seeded test account
  /// only. Import with `@_spi(Testing) import RakAuth`.
  @_spi(Testing) @discardableResult
  public func signInWithPassword(email: String, password: String) async throws -> AuthSession {
    try await signIn("token", grant: "password", body: ["email": email, "password": password])
  }

  /// Forgets the session on this device at once, then revokes it on the server when online
  /// (`scope=local`: other devices stay signed in). If the access token had already expired the
  /// revoke is refused, and the refresh token lapses on the server's own schedule.
  public func signOut() async {
    refreshing?.task.cancel()
    refreshing = nil
    generation += 1
    let token = currentSession()?.accessToken
    keep(nil)
    try? store.saveVerifier(nil)
    logger.info("signed out")
    if let token {
      _ = try? await post("logout", query: [URLQueryItem(name: "scope", value: "local")], body: [:], bearer: token)
    }
  }

  // MARK: Plumbing

  @discardableResult
  private func signIn(
    _ path: String, grant: String? = nil, body: [String: any Sendable], bearer: String? = nil,
    generation started: Int? = nil
  ) async throws -> AuthSession {
    let query = grant.map { [URLQueryItem(name: "grant_type", value: $0)] } ?? []
    let data = try await post(path, query: query, body: body, bearer: bearer)
    let token: TokenResponse
    do { token = try JSONDecoder().decode(TokenResponse.self, from: data) } catch {
      logger.error("sign-in answer had an unexpected shape", error)
      throw AuthError(.unexpected)
    }
    let session = AuthSession(
      accessToken: token.access_token, refreshToken: token.refresh_token,
      expiresAt: token.expires_at.map { Date(timeIntervalSince1970: $0) }
        ?? now().addingTimeInterval(token.expires_in ?? 3_600),
      userId: token.user.id, email: token.user.email, providers: token.user.app_metadata?.providers)
    if started == nil, let admit {
      let before = generation
      do { try await admit(session) } catch {
        logger.warning("sign-in refused by the app", error)
        await revoke(session)
        throw error
      }
      // a sign-out or another sign-in while the check ran wins
      guard before == generation else {
        await revoke(session)
        throw AuthError(.signedOut)
      }
    }
    if let started {
      // a refresh or a link belongs to the session it started from
      guard started == generation else { throw AuthError(.signedOut) }
    }
    if started == nil || bearer != nil {
      // a new session outranks any refresh still in flight
      generation += 1
    }
    keep(session)
    logger.info(started == nil ? "signed in" : "refreshed")
    return session
  }

  /// A session that never became this client's: revoked on the server, in a task of its own so
  /// that a cancelled sign-in still revokes it.
  private func revoke(_ session: AuthSession) async {
    let token = session.accessToken
    await Task {
      _ = try? await post("logout", query: [URLQueryItem(name: "scope", value: "local")], body: [:], bearer: token)
    }.value
  }

  private struct TokenResponse: Decodable {
    struct User: Decodable {
      struct AppMetadata: Decodable { var providers: [String]? }
      var id: UUID
      var email: String?
      var app_metadata: AppMetadata?
    }
    var access_token: String
    var refresh_token: String
    var expires_in: Double?
    var expires_at: Double?
    var user: User
  }

  private func post(
    _ path: String, query: [URLQueryItem] = [], body: [String: any Sendable], bearer: String? = nil
  ) async throws -> Data {
    var request = URLRequest(url: config.identityURL.endpoint("auth/v1/" + path, query: query))
    request.httpMethod = "POST"
    request.timeoutInterval = path == "logout" ? 10 : 30
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(config.publishableKey, forHTTPHeaderField: "apikey")
    // a legacy anon key is a JWT and may ride as the bearer; a new sb_publishable_ key must not
    if let bearer = bearer ?? (config.publishableKey.hasPrefix("eyJ") ? config.publishableKey : nil) {
      request.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization")
    }
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let data: Data
    let response: HTTPURLResponse
    do {
      (data, response) = try await transport.send(request)
    } catch {
      throw AuthError.transport(error)
    }
    guard (200..<300).contains(response.statusCode) else {
      let error = AuthError.response(status: response.statusCode, data: data)
      logger.warning("auth/v1/\(path) failed with \(response.statusCode)", error)
      throw error
    }
    return data
  }

  static func validated(_ email: String) throws -> String {
    let trimmed = email.trimmingCharacters(in: .whitespacesAndNewlines)
    let parts = trimmed.split(separator: "@", omittingEmptySubsequences: false)
    guard parts.count == 2, !parts[0].isEmpty, parts[1].contains("."), !parts[1].hasPrefix("."),
      !parts[1].hasSuffix("."), !trimmed.contains(" ")
    else { throw AuthError(.invalidEmail) }
    return trimmed
  }
}
