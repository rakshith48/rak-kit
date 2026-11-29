import Foundation
import RakAuth
import Synchronization

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// An in-memory Supabase Auth with closed sign-up, for tests and previews: emailed codes and
/// links, Sign in with Apple, password, refresh-token rotation and sign-out, answered the way the
/// real service answers. Anything else (PostgREST, functions) answers from `script`, or 404.
///
/// Only people added with `add(_:)` can sign in, as on a project with `disable_signup`.
public final class ScriptedTransport: HTTPTransport {
  public struct Person: Sendable {
    public var id: UUID
    public var email: String
    public var password: String?
    /// The `sub` of an Apple identity token that signs this person in.
    public var appleSubject: String?

    public init(id: UUID = UUID(), email: String, password: String? = nil, appleSubject: String? = nil) {
      self.id = id
      self.email = email
      self.password = password
      self.appleSubject = appleSubject
    }
  }

  /// A canned answer: status and a JSON body.
  public struct Reply: Sendable {
    public var status: Int
    public var json: String

    public init(_ status: Int, _ json: String = "{}") {
      self.status = status
      self.json = json
    }
  }

  public struct Request: Sendable {
    public var host: String
    public var path: String
    public var query: [String: String]
    /// Header names lowercased.
    public var headers: [String: String]
    public var body: [String: String]
  }

  struct State {
    var online = true
    var people: [Person] = []
    var codes: [String: String] = [:]
    var links: [String: (email: String, challenge: String?)] = [:]
    var refreshTokens: [String: UUID] = [:]
    var issued = 0
    var requests: [Request] = []
    var script: [String: [Reply]] = [:]
    var expiresIn: Double = 3_600
    var codeLength = 8
  }

  let state = Mutex(State())

  public init(people: [Person] = []) {
    state.withLock { $0.people = people }
  }

  // MARK: Test controls

  public var online: Bool {
    get { state.withLock { $0.online } }
    set { state.withLock { $0.online = newValue } }
  }

  /// Seconds until an issued access token expires (under 60 makes every call refresh first).
  public var expiresIn: Double {
    get { state.withLock { $0.expiresIn } }
    set { state.withLock { $0.expiresIn = newValue } }
  }

  /// Digits in an emailed code.
  public var codeLength: Int {
    get { state.withLock { $0.codeLength } }
    set { state.withLock { $0.codeLength = newValue } }
  }

  public func add(_ person: Person) { state.withLock { $0.people.append(person) } }

  public func person(_ email: String) -> Person? {
    state.withLock { s in s.people.first { $0.email.lowercased() == email.lowercased() } }
  }

  /// The code in the newest email to `email`.
  public func lastCode(for email: String) -> String? { state.withLock { $0.codes[email.lowercased()] } }

  /// The callback URL of the newest emailed link to `email`.
  public func lastLink(for email: String, callback: URL) -> URL? {
    state.withLock { s in
      guard let code = s.links.first(where: { $0.value.email == email.lowercased() })?.key else { return nil }
      return URL(string: callback.absoluteString + "?code=" + code)
    }
  }

  /// Every request so far, oldest first.
  public var requests: [Request] { state.withLock { $0.requests } }

  /// Answers the next request to `path` (`/auth/v1/otp`, `/rest/v1/rpc/name`) with `reply`,
  /// once. Queue several for several requests.
  public func script(_ path: String, _ reply: Reply) { state.withLock { $0.script[path, default: []].append(reply) } }

  /// Revokes every refresh token, as a sign-out on another device with `scope=global` would.
  public func revokeAll() { state.withLock { $0.refreshTokens = [:] } }

  /// A session for `email` as a sign-in would issue it, without a request.
  public func issueSession(for email: String) -> AuthSession? {
    state.withLock { s in
      guard let person = s.people.first(where: { $0.email.lowercased() == email.lowercased() }) else { return nil }
      return Self.session(for: person, in: &s)
    }
  }

  // MARK: HTTPTransport

  public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let url = request.url!
    let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let query = Dictionary(items.map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { $1 })
    let object = (request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
    let body = object.mapValues { value in (value as? Bool).map { $0 ? "true" : "false" } ?? "\(value)" }
    let headers = Dictionary(
      (request.allHTTPHeaderFields ?? [:]).map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: { $1 })
    let recorded = Request(host: url.host ?? "", path: url.path, query: query, headers: headers, body: body)
    let reply: Reply = try state.withLock { s in
      guard s.online else { throw URLError(.notConnectedToInternet) }
      s.requests.append(recorded)
      if var queued = s.script[url.path], !queued.isEmpty {
        let next = queued.removeFirst()
        s.script[url.path] = queued
        return next
      }
      return Self.answer(recorded, object, in: &s)
    }
    let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: nil, headerFields: nil)!
    return (Data(reply.json.utf8), response)
  }

  static func answer(_ request: Request, _ object: [String: Any], in s: inout State) -> Reply {
    let body = request.body
    func person(_ email: String?) -> Person? {
      s.people.first { $0.email.lowercased() == email?.lowercased() }
    }
    switch request.path {
    case "/auth/v1/otp":
      guard let email = body["email"]?.lowercased() else { return Reply(400, #"{"msg":"missing email"}"#) }
      guard person(email) != nil else {
        if (object["create_user"] as? Bool) == false {
          return Reply(422, #"{"code":422,"error_code":"otp_disabled","msg":"Signups not allowed for otp"}"#)
        }
        return Reply(422, #"{"code":422,"error_code":"signup_disabled","msg":"Signups not allowed for this instance"}"#)
      }
      s.issued += 1
      let code = String((String(repeating: "0", count: 10) + String(1_234_567 + s.issued * 7_919)).suffix(s.codeLength))
      s.codes[email] = code
      if body["code_challenge"] != nil || request.query["redirect_to"] != nil {
        s.links = s.links.filter { $0.value.email != email }
        s.links["link-\(s.issued)"] = (email, body["code_challenge"])
      }
      return Reply(200)
    case "/auth/v1/verify":
      guard let email = body["email"]?.lowercased(), let token = body["token"], s.codes[email] == token,
        let who = person(email)
      else { return Reply(403, #"{"code":403,"error_code":"otp_expired","msg":"Token has expired or is invalid"}"#) }
      s.codes[email] = nil
      return sessionReply(for: who, in: &s)
    case "/auth/v1/logout":
      if let bearer = request.headers["authorization"]?.replacingOccurrences(of: "Bearer ", with: "") {
        let user = s.refreshTokens.first { "access-\($0.key)" == bearer }?.value
        if let user { s.refreshTokens = s.refreshTokens.filter { $0.value != user } }
      }
      return Reply(204, "")
    case "/auth/v1/token":
      switch request.query["grant_type"] {
      case "refresh_token":
        guard let token = body["refresh_token"], let user = s.refreshTokens.removeValue(forKey: token),
          let who = s.people.first(where: { $0.id == user })
        else {
          return Reply(
            400,
            #"{"code":400,"error_code":"refresh_token_not_found","msg":"Invalid Refresh Token: Refresh Token Not Found"}"#
          )
        }
        return sessionReply(for: who, in: &s)
      case "pkce":
        guard let code = body["auth_code"], let link = s.links.removeValue(forKey: code), let who = person(link.email)
        else {
          return Reply(
            404,
            #"{"code":404,"error_code":"flow_state_not_found","msg":"invalid flow state, no valid flow state found"}"#)
        }
        if let challenge = link.challenge, challenge != PKCE.challenge(for: body["code_verifier"] ?? "") {
          return Reply(
            400,
            #"{"code":400,"error_code":"bad_code_verifier","msg":"code challenge does not match previously saved code verifier"}"#
          )
        }
        return sessionReply(for: who, in: &s)
      case "password":
        guard let who = person(body["email"]), who.password != nil, who.password == body["password"] else {
          return Reply(400, #"{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}"#)
        }
        return sessionReply(for: who, in: &s)
      case "id_token" where body["link_identity"] == "true":
        let bearer = request.headers["authorization"]?.replacingOccurrences(of: "Bearer ", with: "")
        guard let user = s.refreshTokens.first(where: { "access-\($0.key)" == bearer })?.value,
          let index = s.people.firstIndex(where: { $0.id == user }), let subject = body["id_token"]
        else {
          return Reply(
            401, #"{"code":401,"error_code":"no_authorization","msg":"This endpoint requires a valid Bearer token"}"#)
        }
        if let owner = s.people.first(where: { $0.appleSubject == subject }) {
          return owner.id == user
            ? Reply(422, #"{"code":422,"error_code":"identity_already_exists","msg":"Identity is already linked"}"#)
            : Reply(
              422,
              #"{"code":422,"error_code":"identity_already_exists","msg":"Identity is already linked to another user"}"#
            )
        }
        s.people[index].appleSubject = subject
        return sessionReply(for: s.people[index], in: &s)
      case "id_token":
        let subject = body["id_token"]
        guard let who = s.people.first(where: { $0.appleSubject != nil && $0.appleSubject == subject }) else {
          return Reply(
            422, #"{"code":422,"error_code":"signup_disabled","msg":"Signups not allowed for this instance"}"#)
        }
        return sessionReply(for: who, in: &s)
      default:
        return Reply(400, #"{"msg":"unsupported grant_type"}"#)
      }
    default:
      return Reply(404, #"{"message":"no route \#(request.path)"}"#)
    }
  }

  static func session(for person: Person, in s: inout State) -> AuthSession {
    s.issued += 1
    let refresh = "refresh-\(s.issued)"
    s.refreshTokens[refresh] = person.id
    return AuthSession(
      accessToken: "access-\(refresh)", refreshToken: refresh, expiresAt: Date().addingTimeInterval(s.expiresIn),
      userId: person.id, email: person.email, providers: person.appleSubject == nil ? ["email"] : ["email", "apple"])
  }

  static func sessionReply(for person: Person, in s: inout State) -> Reply {
    let issued = session(for: person, in: &s)
    let object: [String: Any] = [
      "access_token": issued.accessToken, "refresh_token": issued.refreshToken, "expires_in": s.expiresIn,
      "token_type": "bearer",
      "user": [
        "id": person.id.uuidString.lowercased(), "email": person.email,
        "app_metadata": ["providers": person.appleSubject == nil ? ["email"] : ["email", "apple"]],
      ] as [String: Any],
    ]
    let data = try! JSONSerialization.data(withJSONObject: object)
    return Reply(200, String(decoding: data, as: UTF8.self))
  }
}

/// Ready-made clients over a `ScriptedTransport`, signed in or out.
public enum FakeAuth {
  public static let identityURL = URL(string: "https://identity.example.test")!
  public static let callback = URL(string: "rakkit-test://auth-callback")!

  public static func config(callback: URL = callback) -> AuthConfig {
    AuthConfig(identityURL: identityURL, publishableKey: "publishable-test-key", callback: callback)
  }

  /// A client on `server`; signed in as `email` (added to the server if missing) when given.
  public static func client(
    server: ScriptedTransport = ScriptedTransport(), signedInAs email: String? = nil,
    store: any SessionStore = InMemorySessionStore(), callback: URL = callback
  ) throws -> AuthClient {
    if let email {
      if server.person(email) == nil { server.add(.init(email: email)) }
      try store.save(server.issueSession(for: email))
    }
    return AuthClient(config: config(callback: callback), store: store, transport: server)
  }
}
