#if os(iOS)
  import AuthenticationServices
  import RakAuth
  import SwiftUI

  /// A native sign-in screen: email, then the emailed code (or its link opened on this iPhone),
  /// and Sign in with Apple when the app has the capability. System components only; the
  /// primary action is a Liquid Glass button on the controls layer, tinted with the app's tint.
  ///
  /// It only signs in. What happens next is the app's: `onSignedIn` runs whenever the client
  /// reports a signed-in session, including one from the emailed link the app passed to
  /// `AuthClient.handle(callback:)`. Put it in the app's own navigation or sheet.
  ///
  /// Accessibility identifiers: `auth.signIn` (root), `auth.email`, `auth.sendCode`, `auth.code`,
  /// `auth.verify`, `auth.changeEmail`, `auth.apple`, `auth.error`.
  public struct RakSignInView: View {
    let auth: AuthClient
    let appName: String
    let tagline: String?
    let signInWithApple: Bool
    let describe: @MainActor (AuthError) -> String
    let onSignedIn: @MainActor (AuthSession) -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var email = ""
    @State private var code = ""
    @State private var sentTo: String?
    @State private var working = false
    @State private var error: AuthError?
    @State private var nonce = AppleSignInNonce()
    @FocusState private var focus: Field?

    enum Field { case email, code }

    /// - Parameters:
    ///   - signInWithApple: show the system button; the app needs the Sign in with Apple
    ///     capability and the identity project's Apple provider.
    ///   - describe: the app's copy for a failure; the kit's neutral copy by default.
    public init(
      auth: AuthClient, appName: String, tagline: String? = nil, signInWithApple: Bool = false,
      describe: @escaping @MainActor (AuthError) -> String = { $0.message },
      onSignedIn: @escaping @MainActor (AuthSession) -> Void = { _ in }
    ) {
      self.auth = auth
      self.appName = appName
      self.tagline = tagline
      self.signInWithApple = signInWithApple
      self.describe = describe
      self.onSignedIn = onSignedIn
    }

    public var body: some View {
      Form {
        header
        if let sentTo {
          codeSections(sentTo)
        } else {
          emailSections
        }
        if let error {
          Section {
            Label(describe(error), systemImage: "exclamationmark.triangle")
              .foregroundStyle(.red)
              .accessibilityIdentifier("auth.error")
          }
        }
      }
      .safeAreaInset(edge: .bottom) { primaryButton }
      .task { await followSignIn() }
      .onAppear { focus = sentTo == nil ? .email : .code }
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("auth.signIn")
    }

    private var header: some View {
      Section {
        VStack(alignment: .leading, spacing: 6) {
          Text(appName).font(.largeTitle.bold())
          if let tagline { Text(tagline).font(.body).foregroundStyle(.secondary) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
      }
    }

    @ViewBuilder private var emailSections: some View {
      Section {
        TextField("Email", text: $email)
          .textContentType(.emailAddress)
          .keyboardType(.emailAddress)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .submitLabel(.send)
          .onSubmit { send() }
          .focused($focus, equals: .email)
          .accessibilityIdentifier("auth.email")
      } footer: {
        Text("We'll email you a sign-in code. No password.")
      }
      if signInWithApple {
        Section {
          appleButton
        }
      }
    }

    private var appleButton: some View {
      SignInWithAppleButton(.signIn) { request in
        nonce = AppleSignInNonce()
        request.requestedScopes = [.email]
        request.nonce = nonce.hashed
      } onCompletion: { result in
        apple(result)
      }
      .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
      .frame(minHeight: 50)
      .listRowInsets(EdgeInsets())
      .accessibilityIdentifier("auth.apple")
    }

    @ViewBuilder private func codeSections(_ sentTo: String) -> some View {
      Section {
        TextField("Code", text: $code)
          .textContentType(.oneTimeCode)
          .keyboardType(.numberPad)
          .font(.title2.monospacedDigit())
          .focused($focus, equals: .code)
          .accessibilityIdentifier("auth.code")
      } header: {
        Text("Check \(sentTo)")
      } footer: {
        Text("Enter the code from the email, or open its link on this iPhone.")
      }
      Section {
        Button("Use another email") {
          self.sentTo = nil
          code = ""
          error = nil
          focus = .email
        }
        .accessibilityIdentifier("auth.changeEmail")
      }
    }

    private var primaryButton: some View {
      let sending = sentTo == nil
      return Button {
        if sending { send() } else { verify() }
      } label: {
        ZStack {
          Text(sending ? "Email me a code" : "Sign in").opacity(working ? 0 : 1)
          if working { ProgressView() }
        }
        .frame(maxWidth: .infinity)
      }
      .buttonStyle(.glassProminent)
      .controlSize(.large)
      .disabled(!canContinue)
      .padding(.horizontal)
      .padding(.bottom, 8)
      .accessibilityIdentifier(sending ? "auth.sendCode" : "auth.verify")
    }

    private func followSignIn() async {
      for await state in await auth.state() {
        guard case .signedIn = state, let session = await auth.currentSession() else { continue }
        working = false
        onSignedIn(session)
      }
    }

    private var canContinue: Bool {
      guard !working else { return false }
      return sentTo == nil
        ? email.contains("@") : code.filter(\.isWholeNumber).count >= auth.config.otpDigits.lowerBound
    }

    private func send() {
      guard canContinue else { return }
      let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
      run {
        try await auth.sendCode(to: address)
        sentTo = address
        focus = .code
      }
    }

    private func verify() {
      guard canContinue, let sentTo else { return }
      run { try await auth.verify(code: code, email: sentTo) }
    }

    private func apple(_ result: Result<ASAuthorization, any Error>) {
      switch result {
      case .failure(let failure):
        if (failure as? ASAuthorizationError)?.code != .canceled {
          auth.logger.error("Sign in with Apple didn't finish", failure)
          error = AuthError(.unexpected, message: "Sign in with Apple didn't finish. Try again, or use your email.")
        }
      case .success(let authorization):
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
          let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) })
        else {
          error = AuthError(.unexpected, message: "Sign in with Apple didn't finish. Try again, or use your email.")
          return
        }
        let raw = nonce.raw
        run { try await auth.signInWithApple(idToken: token, nonce: raw) }
      }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
      working = true
      error = nil
      Task {
        do { try await work() } catch let failure as AuthError { error = failure } catch {
          self.error = AuthError(.unexpected)
        }
        working = false
      }
    }
  }
#endif
