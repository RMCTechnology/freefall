import Foundation
import FreefallControl
import FreefallCore

/// Builds `SessionConfiguration` from the app settings (platform-independent).
public enum SessionConfigurationFactory {
    /// Build the configuration for a new session.
    ///
    /// - Parameters:
    ///   - settings: current settings (environment overrides already applied).
    ///   - tokenStore: where the bearer token lives; read lazily per connect.
    ///   - mode: session mode.
    ///   - client: client/build/display info.
    ///   - capabilities: what the client can do right now.
    /// - Throws: `SessionStartFailure.notConfigured` or `.missingToken`.
    public static func make(
        settings: AppSettings,
        tokenStore: any AuthTokenStore,
        mode: SessionMode,
        client: ClientInfo,
        capabilities: ClientCapabilities
    ) throws -> SessionConfiguration {
        let s = settings.normalized()
        guard SettingsValidator.canStartSession(s), case .success(let endpoints) = GatewayEndpoints.parse(s.gatewayURL) else {
            throw SessionStartFailure.notConfigured
        }
        guard let token = try? tokenStore.token(), !token.isEmpty else {
            throw SessionStartFailure.missingToken
        }
        return SessionConfiguration(
            endpoint: TransportEndpoint(url: endpoints.sessionURL),
            authTokenProvider: tokenStore.tokenProvider(),
            workspaceId: s.workspaceId,
            locale: s.language,
            mode: mode,
            client: client,
            capabilities: capabilities,
            appPolicy: s.appPolicy
        )
    }

    /// Controller options matching the control layer (Esc-twice window).
    public static func controllerOptions() -> SessionControllerOptions {
        SessionControllerOptions(escapeTwiceWindowMs: ControlDefaults.doubleEscapeWindowMs)
    }
}
