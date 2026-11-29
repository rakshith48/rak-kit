#if canImport(SwiftUI)
  import RakAuth
  import SwiftUI

  #if os(iOS)
    import RakAuthUI
  #endif

  /// Who's signed in, and the emailed link's callback, on iPhone and Watch.
  public struct SampleRootView: View {
    let backend: SampleBackend
    @State private var state: AuthState = .signedOut
    @State private var error: AuthError?

    public init(backend: SampleBackend) {
      self.backend = backend
    }

    public var body: some View {
      VStack(spacing: 12) {
        switch state {
        case .signedIn(_, let email):
          Text(email ?? "Signed in").accessibilityIdentifier("sample.email")
          Button("Sign out", role: .destructive) {
            Task { await backend.auth.signOut() }
          }
          .buttonStyle(.glass)
          .accessibilityIdentifier("sample.signOut")
        case .signedOut, .unavailable:
          #if os(iOS)
            RakSignInView(
              auth: backend.auth, appName: "Sample", tagline: "Sign in to sync.", signInWithApple: true,
              describe: { $0.kind == .notInvited ? "Ask the owner to add you." : $0.message })
          #else
            Text("Sign in on your iPhone").accessibilityIdentifier("sample.signedOut")
          #endif
        }
        if let error {
          Text(error.message).foregroundStyle(.red).accessibilityIdentifier("sample.error")
        }
      }
      .task { for await value in await backend.auth.state() { state = value } }
      .onOpenURL { url in
        Task {
          do { try await backend.auth.handle(callback: url) } catch let failure as AuthError { error = failure } catch {
          }
        }
      }
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("sample.root")
    }
  }
#endif
