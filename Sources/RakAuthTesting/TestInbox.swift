import Foundation

#if canImport(FoundationNetworking)
  import FoundationNetworking
#endif

/// Where an end-to-end test reads the code a real sign-in email carried.
public protocol TestInbox: Sendable {
  /// The code in the newest sign-in email to `email` that arrived at or after `since`.
  func newestCode(for email: String, since: Date) async throws -> String?
}

extension TestInbox {
  /// Polls until a code arrives or `timeout` passes.
  public func waitForCode(
    for email: String, since: Date, timeout: Duration = .seconds(300), every interval: Duration = .seconds(5)
  ) async throws -> String {
    let deadline = ContinuousClock.now + timeout
    while ContinuousClock.now < deadline {
      if let code = try await newestCode(for: email, since: since) { return code }
      try await Task.sleep(for: interval)
    }
    throw TestInboxTimeout(email: email)
  }
}

public struct TestInboxTimeout: Error, CustomStringConvertible {
  public var email: String
  public var description: String { "no sign-in code arrived in time" }
}

/// The first word of the email that is only 6 to 10 digits (punctuation around it aside): the
/// one-time code. Digits inside links and tokens don't count.
public func signInCode(in text: String, digits: ClosedRange<Int> = 6...10) -> String? {
  let punctuation = CharacterSet(charactersIn: ".,:;!?()[]{}<>\"'*")
  for word in text.split(whereSeparator: { $0.isWhitespace }) {
    let core = word.trimmingCharacters(in: punctuation)
    if digits.contains(core.count), core.allSatisfy({ $0.isASCII && $0.isNumber }) { return core }
  }
  return nil
}

/// A file another process writes the code into (a mail hook, a person, a script), newer than
/// `since`. Tempo's `E2E_CODE_FILE` works this way.
public struct FileTestInbox: TestInbox {
  public let path: String

  public init(path: String) {
    self.path = path
  }

  public func newestCode(for email: String, since: Date) async throws -> String? {
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: path),
      let modified = attributes[.modificationDate] as? Date, modified >= since,
      let text = try? String(contentsOfFile: path, encoding: .utf8)
    else { return nil }
    return signInCode(in: text)
  }
}

/// An AgentMail inbox (https://docs.agentmail.to), for cloud agents whose test address is an
/// AgentMail address. The API key comes from the environment, never from the repo.
public struct AgentMailTestInbox: TestInbox {
  public let inboxId: String
  let apiKey: String
  let baseURL: URL
  let transport: @Sendable (URLRequest) async throws -> (Data, URLResponse)

  public init(
    inboxId: String, apiKey: String, baseURL: URL = URL(string: "https://api.agentmail.to/v0")!,
    transport: @escaping @Sendable (URLRequest) async throws -> (Data, URLResponse) = {
      try await URLSession.shared.data(for: $0)
    }
  ) {
    self.inboxId = inboxId
    self.apiKey = apiKey
    self.baseURL = baseURL
    self.transport = transport
  }

  struct MessageList: Decodable {
    struct Item: Decodable {
      var message_id: String
      var timestamp: String
      var to: [String]
      var preview: String?
    }
    var messages: [Item]
  }

  struct Message: Decodable {
    var text: String?
    var extracted_text: String?
    var preview: String?
  }

  public func newestCode(for email: String, since: Date) async throws -> String? {
    let inbox = baseURL.appendingPathComponent("inboxes").appendingPathComponent(inboxId)
    var list = URLComponents(url: inbox.appendingPathComponent("messages"), resolvingAgainstBaseURL: false)!
    list.queryItems = [
      URLQueryItem(name: "limit", value: "10"), URLQueryItem(name: "to", value: email),
      URLQueryItem(name: "after", value: since.formatted(.iso8601)),
    ]
    let messages = try await get(list.url!, as: MessageList.self).messages
    let iso = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    let recent = messages.filter { item in
      let sent = (try? iso.parse(item.timestamp)) ?? (try? Date.ISO8601FormatStyle().parse(item.timestamp))
      return (sent ?? .distantPast) >= since && item.to.contains { $0.lowercased().contains(email.lowercased()) }
    }
    guard let newest = recent.first else { return nil }
    let message = try await get(
      inbox.appendingPathComponent("messages").appendingPathComponent(newest.message_id), as: Message.self)
    return signInCode(in: message.extracted_text ?? message.text ?? message.preview ?? newest.preview ?? "")
  }

  private func get<T: Decodable>(_ url: URL, as: T.Type) async throws -> T {
    var request = URLRequest(url: url)
    request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
    let (data, response) = try await transport(request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw URLError(.badServerResponse)
    }
    return try JSONDecoder().decode(T.self, from: data)
  }
}
