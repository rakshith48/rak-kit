import Foundation
import RakAuthTesting
import Testing

@testable import RakAuth

@Suite struct DataClientTests {
  let server = ScriptedTransport()
  let dataURL = URL(string: "https://data.example.test")!

  struct Echo: Codable, Equatable, Sendable { var value: Int }

  func data(_ auth: AuthClient) -> DataClient {
    DataClient(dataURL: dataURL, publishableKey: "data-key", auth: auth, transport: server)
  }

  @Test func callsTheDataProjectWithTheIdentityToken() async throws {
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    server.script("/rest/v1/rpc/echo", .init(200, #"{"value":7}"#))
    let result = try await data(auth).rpc("echo", Echo(value: 7), as: Echo.self)
    #expect(result == Echo(value: 7))
    let request = try #require(server.requests.last)
    #expect(request.host == "data.example.test")
    #expect(request.headers["apikey"] == "data-key")
    let token = try #require(await auth.currentSession()?.accessToken)
    #expect(request.headers["Authorization"] == "Bearer \(token)")
    #expect(request.body["value"] == "7")
  }

  @Test func a401RefreshesOnceAndRetries() async throws {
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    server.script("/rest/v1/rpc/echo", .init(401, #"{"message":"JWT expired"}"#))
    server.script("/rest/v1/rpc/echo", .init(200, #"{"value":1}"#))
    #expect(try await data(auth).rpc("echo", Echo(value: 1), as: Echo.self) == Echo(value: 1))
    #expect(server.requests.map(\.path) == ["/rest/v1/rpc/echo", "/auth/v1/token", "/rest/v1/rpc/echo"])
  }

  @Test func a401AfterRefreshingIsSignedOut() async throws {
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    server.script("/rest/v1/rpc/echo", .init(401))
    server.script("/rest/v1/rpc/echo", .init(401))
    let error = await #expect(throws: AuthError.self) {
      try await data(auth).rpc("echo", Echo(value: 1), as: Echo.self)
    }
    #expect(error?.kind == .signedOut)
  }

  @Test func nobodySignedInSendsNothing() async throws {
    let auth = try FakeAuth.client(server: server)
    let error = await #expect(throws: AuthError.self) {
      try await data(auth).rpc("echo", Echo(value: 1), as: Echo.self)
    }
    #expect(error?.kind == .signedOut)
    #expect(server.requests.isEmpty)
  }

  @Test func aRefusalCarriesTheServersMessage() async throws {
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    server.script("/rest/v1/rpc/echo", .init(400, #"{"code":"22023","message":"refused by the test"}"#))
    let error = await #expect(throws: AuthError.self) {
      try await data(auth).rpc("echo", Echo(value: 1), as: Echo.self)
    }
    #expect(error?.kind == .server(400))
    #expect(error?.serverMessage == "refused by the test")
    #expect(error?.isRetryable == false)
  }

  @Test func anUnexpectedShapeIsReported() async throws {
    let auth = try FakeAuth.client(server: server, signedInAs: "person@example.test")
    server.script("/rest/v1/rpc/echo", .init(200, #"{"other":true}"#))
    let error = await #expect(throws: AuthError.self) {
      try await data(auth).rpc("echo", Echo(value: 1), as: Echo.self)
    }
    #expect(error?.kind == .unexpected)
  }
}
