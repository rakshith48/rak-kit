import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// PostgREST calls to an app's data project as the person signed in to the identity project.
/// The data project's publishable key goes in `apikey`; the identity token goes in
/// `Authorization`. For apps without an SDK; an SDK can take `AuthClient.accessToken()` instead.
public struct DataClient: Sendable {
  public let dataURL: URL
  public let publishableKey: String
  public let auth: AuthClient
  let transport: any HTTPTransport

  public init(
    dataURL: URL, publishableKey: String, auth: AuthClient, transport: any HTTPTransport = URLSessionTransport()
  ) {
    self.dataURL = dataURL
    self.publishableKey = publishableKey
    self.auth = auth
    self.transport = transport
  }

  /// Calls a Postgres function (`POST /rest/v1/rpc/<function>`). A 401 refreshes the token and
  /// retries once (a clock behind real time can make an expired token look valid), then throws
  /// `.signedOut`. Throws `.signedOut` straight away when nobody is signed in.
  public func rpc<Body: Encodable & Sendable, Result: Decodable & Sendable>(
    _ function: String, _ body: Body, as: Result.Type = Result.self, encoder: JSONEncoder = JSONEncoder(),
    decoder: JSONDecoder = JSONDecoder()
  ) async throws -> Result {
    let payload = try encoder.encode(body)
    let data = try await send("rest/v1/rpc/\(function)", payload, rejected: nil)
    do {
      return try decoder.decode(Result.self, from: data)
    } catch {
      auth.logger.error("rpc \(function) returned an unexpected shape", error)
      throw AuthError(.unexpected)
    }
  }

  /// `rejected`: the access token a first try was refused with.
  private func send(_ path: String, _ payload: Data, rejected: String?) async throws -> Data {
    let current: AuthSession?
    if let rejected {
      current = try await auth.session(replacing: rejected)
    } else {
      current = try await auth.validSession()
    }
    guard let session = current else { throw AuthError(.signedOut) }
    var request = URLRequest(url: dataURL.endpoint(path))
    request.httpMethod = "POST"
    request.timeoutInterval = 30
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(publishableKey, forHTTPHeaderField: "apikey")
    request.setValue("Bearer \(session.accessToken)", forHTTPHeaderField: "Authorization")
    request.httpBody = payload
    let data: Data
    let response: HTTPURLResponse
    do {
      (data, response) = try await transport.send(request)
    } catch {
      throw AuthError.transport(error)
    }
    guard (200..<300).contains(response.statusCode) else {
      auth.logger.warning("\(path) failed with \(response.statusCode)")
      if response.statusCode == 401 {
        if rejected == nil { return try await send(path, payload, rejected: session.accessToken) }
        throw AuthError(.signedOut)
      }
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      let message = (object?["message"] ?? object?["msg"]) as? String
      throw AuthError(.server(response.statusCode), message: message, serverMessage: message)
    }
    return data
  }
}
