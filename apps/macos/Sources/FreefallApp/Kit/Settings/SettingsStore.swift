import Foundation

/// Loads and saves `AppSettings`.
public protocol SettingsStore: Sendable {
    /// The stored settings, or defaults when nothing (valid) is stored.
    func load() -> AppSettings
    /// Persist `settings`.
    func save(_ settings: AppSettings)
}

/// `SettingsStore` backed by `UserDefaults` (one JSON blob under `key`).
///
/// Only non-secret preferences are stored here; the access token goes to an
/// `AuthTokenStore`. `UserDefaults` is thread-safe, hence `@unchecked Sendable`.
public final class UserDefaultsSettingsStore: SettingsStore, @unchecked Sendable {
    /// Default key in the app's defaults domain.
    public static let defaultKey = "freefall.settings.v1"

    private let defaults: UserDefaults
    private let key: String

    public init(defaults: UserDefaults = .standard, key: String = UserDefaultsSettingsStore.defaultKey) {
        self.defaults = defaults
        self.key = key
    }

    public func load() -> AppSettings {
        guard let data = defaults.data(forKey: key),
              let settings = try? JSONDecoder().decode(AppSettings.self, from: data)
        else { return AppSettings() }
        return settings
    }

    public func save(_ settings: AppSettings) {
        guard let data = try? JSONEncoder().encode(settings) else { return }
        defaults.set(data, forKey: key)
    }
}

/// In-memory `SettingsStore` (tests, previews).
public final class InMemorySettingsStore: SettingsStore, @unchecked Sendable {
    private let lock = NSLock()
    private var stored: AppSettings
    private var saves = 0

    public init(_ settings: AppSettings = AppSettings()) {
        stored = settings
    }

    public func load() -> AppSettings { lock.withLock { stored } }

    public func save(_ settings: AppSettings) {
        lock.withLock {
            stored = settings
            saves += 1
        }
    }

    /// Number of `save` calls.
    public var saveCount: Int { lock.withLock { saves } }
}

// MARK: - Access token

/// Errors from `AuthTokenStore`.
public enum AuthTokenStoreError: Error, Sendable, Hashable {
    /// The store cannot be written (e.g. environment-provided token).
    case readOnly
    /// The platform store failed (OSStatus or similar code). Content-free.
    case storeFailure(Int32)
}

/// Stores the gateway bearer token. Tokens are never logged or written to
/// `UserDefaults`; on macOS they live in the Keychain.
public protocol AuthTokenStore: Sendable {
    /// The stored token, or `nil` when none is configured.
    func token() throws -> String?
    /// Store (replace) the token.
    func setToken(_ token: String) throws
    /// Remove the token. Idempotent.
    func deleteToken() throws
}

/// Read-only token from the `FREEFALL_AUTH_TOKEN` environment variable (development).
public struct EnvironmentTokenStore: AuthTokenStore {
    /// The environment variable read.
    public static let variable = "FREEFALL_AUTH_TOKEN"

    private let environment: [String: String]

    public init(environment: [String: String] = ProcessInfo.processInfo.environment) {
        self.environment = environment
    }

    public func token() throws -> String? {
        guard let value = environment[Self.variable]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }

    public func setToken(_ token: String) throws { throw AuthTokenStoreError.readOnly }

    public func deleteToken() throws { throw AuthTokenStoreError.readOnly }
}

/// In-memory token store (tests, previews).
public final class InMemoryTokenStore: AuthTokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: String?

    public init(token: String? = nil) { value = token }

    public func token() throws -> String? { lock.withLock { value } }

    public func setToken(_ token: String) throws { lock.withLock { value = token } }

    public func deleteToken() throws { lock.withLock { value = nil } }
}

/// Reads from `primary` first and falls back to `fallback`; writes go to `fallback`.
///
/// Used as `ChainedTokenStore(primary: EnvironmentTokenStore(), fallback: KeychainTokenStore())`
/// so a development token in the environment wins over the Keychain.
public struct ChainedTokenStore: AuthTokenStore {
    private let primary: any AuthTokenStore
    private let fallback: any AuthTokenStore

    public init(primary: any AuthTokenStore, fallback: any AuthTokenStore) {
        self.primary = primary
        self.fallback = fallback
    }

    public func token() throws -> String? {
        if let value = try? primary.token(), !value.isEmpty { return value }
        return try fallback.token()
    }

    public func setToken(_ token: String) throws { try fallback.setToken(token) }

    public func deleteToken() throws { try fallback.deleteToken() }
}

/// Errors raised when no usable token exists.
public enum AuthTokenError: Error, Sendable, Hashable {
    /// No token is configured.
    case missing
}

extension AuthTokenStore {
    /// A provider suitable for `SessionConfiguration.authTokenProvider` and the
    /// history client: returns the current token or throws `AuthTokenError.missing`.
    public func tokenProvider() -> @Sendable () async throws -> String {
        let store = self
        return {
            guard let token = try store.token(), !token.isEmpty else { throw AuthTokenError.missing }
            return token
        }
    }
}
