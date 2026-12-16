#if os(macOS)
import Foundation
import Security

/// `AuthTokenStore` in the login Keychain (generic password item).
///
/// The item is only readable while the Mac is unlocked and never syncs to
/// iCloud (`kSecAttrAccessibleWhenUnlockedThisDeviceOnly`). The token value
/// is never logged.
public struct KeychainTokenStore: AuthTokenStore {
    private let service: String
    private let account: String

    public init(service: String = AppInfo.keychainService, account: String = "gateway-access-token") {
        self.service = service
        self.account = account
    }

    private var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    public func token() throws -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data else { return nil }
            return String(data: data, encoding: .utf8)
        case errSecItemNotFound:
            return nil
        default:
            throw AuthTokenStoreError.storeFailure(status)
        }
    }

    public func setToken(_ token: String) throws {
        let data = Data(token.utf8)
        let update: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let status = SecItemUpdate(baseQuery as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var add = baseQuery
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            add[kSecAttrLabel as String] = "Freefall gateway access token"
            let addStatus = SecItemAdd(add as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw AuthTokenStoreError.storeFailure(addStatus) }
        } else if status != errSecSuccess {
            throw AuthTokenStoreError.storeFailure(status)
        }
    }

    public func deleteToken() throws {
        let status = SecItemDelete(baseQuery as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw AuthTokenStoreError.storeFailure(status)
        }
    }
}
#endif
