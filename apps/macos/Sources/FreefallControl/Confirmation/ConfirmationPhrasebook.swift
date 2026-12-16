import FreefallCore

/// User-facing confirmation texts in the supported languages (FR-04, FR-14).
///
/// Texts are built only from the action's risk category and countdown length,
/// never from screen content, so nothing read off the screen is ever spoken.
public enum ConfirmationPhrasebook {
    /// The concrete language for a session locale (`auto` falls back to English).
    public static func language(for locale: SessionLocale) -> Lang {
        locale == .tr ? .tr : .en
    }

    /// Short title for the pill, e.g. "Sending in 3" / "Send?".
    public static func title(for prompt: ConfirmationPrompt, remainingSeconds: Int, locale: SessionLocale) -> String {
        let lang = language(for: locale)
        let phrase = phrases(for: prompt.riskCategory, lang: lang)
        switch prompt.mode {
        case .countdown:
            switch lang {
            case .en: return "\(phrase.ongoing) in \(max(0, remainingSeconds))"
            case .tr: return "\(max(0, remainingSeconds)) sn içinde \(phrase.ongoing)"
            }
        case .explicit:
            return phrase.question
        }
    }

    /// The prompt spoken when the pause begins (the spoken-prompt hook).
    public static func spokenPrompt(for prompt: ConfirmationPrompt, locale: SessionLocale) -> String {
        let lang = language(for: locale)
        let phrase = phrases(for: prompt.riskCategory, lang: lang)
        let seconds = max(1, prompt.seconds)
        switch (prompt.mode, lang) {
        case (.countdown, .en):
            let unit = seconds == 1 ? "second" : "seconds"
            return "\(phrase.ongoing) in \(seconds) \(unit). Say stop or press Escape to cancel."
        case (.countdown, .tr):
            return "\(seconds) saniye içinde \(phrase.ongoing). İptal etmek için dur deyin ya da Escape tuşuna basın."
        case (.explicit, .en):
            return "\(phrase.question) Say yes to confirm or no to cancel."
        case (.explicit, .tr):
            return "\(phrase.question) Onaylamak için evet, iptal için hayır deyin."
        }
    }

    /// Label of the approve button.
    public static func approveLabel(locale: SessionLocale, mode: ConfirmationMode) -> String {
        switch (language(for: locale), mode) {
        case (.en, .countdown): return "Do it now"
        case (.en, .explicit): return "Confirm"
        case (.tr, .countdown): return "Şimdi yap"
        case (.tr, .explicit): return "Onayla"
        }
    }

    /// Label of the deny button.
    public static func denyLabel(locale: SessionLocale) -> String {
        language(for: locale) == .tr ? "İptal" : "Cancel"
    }

    // MARK: - Phrases

    struct Phrase {
        /// What is about to happen: "Sending" (EN, before the time phrase),
        /// "gönderiyorum" (TR, after the time phrase).
        let ongoing: String
        /// The explicit-mode question, e.g. "Should I send it?".
        let question: String
    }

    static func phrases(for risk: RiskCategory, lang: Lang) -> Phrase {
        switch lang {
        case .en:
            switch risk {
            case .send: return Phrase(ongoing: "Sending", question: "Should I send it?")
            case .submit: return Phrase(ongoing: "Submitting", question: "Should I submit it?")
            case .delete: return Phrase(ongoing: "Deleting", question: "Should I delete it?")
            case .purchase: return Phrase(ongoing: "Purchasing", question: "Should I complete the purchase?")
            case .publish: return Phrase(ongoing: "Publishing", question: "Should I publish it?")
            case .settingsChange: return Phrase(ongoing: "Changing the setting", question: "Should I change the setting?")
            case .none, .credential, .payment: return Phrase(ongoing: "Continuing", question: "Should I go ahead?")
            }
        case .tr:
            switch risk {
            case .send: return Phrase(ongoing: "gönderiyorum", question: "Göndereyim mi?")
            case .submit: return Phrase(ongoing: "formu gönderiyorum", question: "Formu göndereyim mi?")
            case .delete: return Phrase(ongoing: "siliyorum", question: "Sileyim mi?")
            case .purchase: return Phrase(ongoing: "satın alıyorum", question: "Satın alma işlemini tamamlayayım mı?")
            case .publish: return Phrase(ongoing: "yayınlıyorum", question: "Yayınlayayım mı?")
            case .settingsChange: return Phrase(ongoing: "ayarı değiştiriyorum", question: "Ayarı değiştireyim mi?")
            case .none, .credential, .payment: return Phrase(ongoing: "devam ediyorum", question: "Devam edeyim mi?")
            }
        }
    }
}
