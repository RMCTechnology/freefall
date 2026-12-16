import Foundation
import FreefallCore

/// A UI string in both supported languages (English and Turkish).
///
/// Freefall's UI language follows the session language setting (EN/TR/auto)
/// rather than the system locale, so strings are kept in code instead of
/// `.strings` tables and can be resolved for either language at run time.
public struct LocalizedText: Sendable, Hashable {
    public let en: String
    public let tr: String

    public init(en: String, tr: String) {
        self.en = en
        self.tr = tr
    }

    /// The text in `lang`.
    public func callAsFunction(_ lang: Lang) -> String {
        switch lang {
        case .en: return en
        case .tr: return tr
        }
    }

    /// The text in `lang` with `{name}` placeholders replaced by `values[name]`.
    public func format(_ lang: Lang, _ values: [String: String]) -> String {
        var result = self(lang)
        for (key, value) in values {
            result = result.replacingOccurrences(of: "{\(key)}", with: value)
        }
        return result
    }
}

/// Resolves the concrete UI/spoken language from the `SessionLocale` setting.
public enum LanguageResolver {
    /// `en`/`tr` map directly; `auto` picks Turkish when the user's first
    /// preferred language is Turkish, otherwise English.
    ///
    /// - Parameters:
    ///   - setting: the configured locale.
    ///   - preferredLanguages: BCP-47 tags in preference order (`Locale.preferredLanguages`).
    public static func resolve(_ setting: SessionLocale, preferredLanguages: [String] = Locale.preferredLanguages) -> Lang {
        switch setting {
        case .en: return .en
        case .tr: return .tr
        case .auto:
            guard let first = preferredLanguages.first?.lowercased() else { return .en }
            return first == "tr" || first.hasPrefix("tr-") || first.hasPrefix("tr_") ? .tr : .en
        }
    }

    /// BCP-47 voice language for speech synthesis.
    public static func speechLanguageCode(_ lang: Lang) -> String {
        switch lang {
        case .en: return "en-US"
        case .tr: return "tr-TR"
        }
    }
}
