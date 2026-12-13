import AuthenticationServices
import Capacitor

/// Sign in with Apple through the system's own sheet. The page sends the result to the server
/// (`POST /api/auth/apple`), which verifies it; nothing is kept here.
@objc(AppleSignInPlugin)
final class AppleSignInPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppleSignInPlugin"
    let jsName = "AppleSignIn"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise)]

    private var pending: CAPPluginCall?

    @objc func signIn(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard self.pending == nil else { return call.reject("A sign-in is already open", "CANCELLED") }
            self.pending = call
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    private func finish(_ answer: (CAPPluginCall) -> Void) {
        pending.map(answer)
        pending = nil
    }
}

extension AppleSignInPlugin: ASAuthorizationControllerDelegate,
    ASAuthorizationControllerPresentationContextProviding
{
    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        // The page asked, so its window is on screen.
        bridge!.viewController!.view.window!
    }

    func authorizationController(
        controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
            let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) })
        else { return finish { $0.reject("Apple returned no identity token", "FAILED") } }
        var result = ["idToken": token]
        result["code"] = credential.authorizationCode.flatMap { String(data: $0, encoding: .utf8) }
        result["givenName"] = credential.fullName?.givenName
        result["familyName"] = credential.fullName?.familyName
        finish { $0.resolve(result) }
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        let cancelled = (error as? ASAuthorizationError)?.code == .canceled
        if !cancelled { AlarmLog.error("Sign in with Apple failed: \(error.localizedDescription)") }
        finish { $0.reject(error.localizedDescription, cancelled ? "CANCELLED" : "FAILED") }
    }
}
