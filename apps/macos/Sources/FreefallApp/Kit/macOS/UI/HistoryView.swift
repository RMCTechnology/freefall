#if os(macOS)
import FreefallCore
import SwiftUI

/// Session history (FR-17): list past sessions, review a session's text log,
/// delete one session or all history.
struct HistoryView: View {
    let viewModel: HistoryViewModel
    @State private var confirmDeleteAll = false
    @State private var confirmDeleteSession: String?

    var body: some View {
        let lang = viewModel.lang
        NavigationSplitView {
            sessionList(lang)
                .navigationSplitViewColumnWidth(min: 240, ideal: 280)
        } detail: {
            detail(lang)
        }
        .toolbar {
            ToolbarItemGroup {
                Button {
                    Task { await viewModel.refresh() }
                } label: {
                    Label(Strings.refresh(lang), systemImage: "arrow.clockwise")
                }
                .keyboardShortcut("r", modifiers: [.command])
                Button(role: .destructive) {
                    confirmDeleteAll = true
                } label: {
                    Label(Strings.deleteAll(lang), systemImage: "trash.slash")
                }
                .disabled(viewModel.sessions.isEmpty)
            }
        }
        .confirmationDialog(Strings.deleteAllConfirmTitle(lang), isPresented: $confirmDeleteAll) {
            Button(Strings.delete(lang), role: .destructive) {
                Task { await viewModel.deleteAll() }
            }
            Button(Strings.cancel(lang), role: .cancel) {}
        } message: {
            Text(Strings.deleteAllConfirmBody(lang))
        }
        .confirmationDialog(
            Strings.deleteSessionConfirmTitle(lang),
            isPresented: Binding(get: { confirmDeleteSession != nil }, set: { if !$0 { confirmDeleteSession = nil } })
        ) {
            Button(Strings.delete(lang), role: .destructive) {
                if let id = confirmDeleteSession {
                    Task { await viewModel.delete(sessionId: id) }
                }
                confirmDeleteSession = nil
            }
            Button(Strings.cancel(lang), role: .cancel) { confirmDeleteSession = nil }
        }
        .task { await viewModel.refresh() }
        .frame(minWidth: 720, minHeight: 440)
    }

    private func sessionList(_ lang: Lang) -> some View {
        List(selection: Binding(
            get: { viewModel.selectedSessionId },
            set: { id in Task { await viewModel.select(id) } }
        )) {
            if let error = viewModel.errorMessage {
                Label(error, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.orange)
            }
            if viewModel.sessions.isEmpty, !viewModel.isLoading, viewModel.errorMessage == nil {
                Text(Strings.historyEmpty(lang)).foregroundStyle(.secondary)
            }
            ForEach(viewModel.sessions) { session in
                SessionRow(session: session, outcome: viewModel.outcomeText(session.outcome), lang: lang)
                    .tag(session.sessionId)
                    .contextMenu {
                        Button(Strings.deleteSession(lang), role: .destructive) {
                            confirmDeleteSession = session.sessionId
                        }
                    }
            }
            if viewModel.nextCursor != nil {
                Button(Strings.loadMore(lang)) {
                    Task { await viewModel.loadMore() }
                }
                .disabled(viewModel.isLoading)
            }
        }
        .overlay {
            if viewModel.isLoading, viewModel.sessions.isEmpty { ProgressView() }
        }
    }

    @ViewBuilder
    private func detail(_ lang: Lang) -> some View {
        if let session = viewModel.selectedSession {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    VStack(alignment: .leading) {
                        Text(session.title.isEmpty ? session.sessionId : session.title)
                            .font(.title3.weight(.semibold))
                        Text(Self.date(session.startedAt))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(Strings.deleteSession(lang), role: .destructive) {
                        confirmDeleteSession = session.sessionId
                    }
                    .keyboardShortcut(.delete, modifiers: [.command])
                }
                if viewModel.isLoadingLog {
                    ProgressView().frame(maxWidth: .infinity)
                } else if viewModel.entries.isEmpty {
                    Text(Strings.logEmpty(lang)).foregroundStyle(.secondary)
                } else {
                    List(viewModel.entries) { entry in
                        LogEntryRow(entry: entry, lang: lang)
                    }
                    .listStyle(.inset)
                }
            }
            .padding()
        } else {
            Text(Strings.selectSession(lang))
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    static func date(_ timestamp: Timestamp) -> String {
        Date(timeIntervalSince1970: Double(timestamp) / 1000).formatted(date: .abbreviated, time: .shortened)
    }
}

/// One session in the list.
struct SessionRow: View {
    let session: SessionSummaryRecord
    let outcome: String
    let lang: Lang

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(session.title.isEmpty ? session.sessionId : session.title)
                .lineLimit(1)
            HStack(spacing: 6) {
                Text(HistoryView.date(session.startedAt))
                Text(outcome)
                Text(Strings.actionsCount.format(lang, ["count": String(session.actionCount)]))
                Text(Strings.minutesCount.format(lang, ["minutes": String(Int(session.activeMinutes.rounded()))]))
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .accessibilityElement(children: .combine)
    }
}

/// One log line.
struct LogEntryRow: View {
    let entry: SessionLogRecord
    let lang: Lang

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: Self.symbol(for: entry.kind))
                .foregroundStyle(.secondary)
                .frame(width: 18)
                .accessibilityLabel(entry.kind.rawValue)
            VStack(alignment: .leading, spacing: 2) {
                Text(entry.text)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) {
                    Text(Date(timeIntervalSince1970: Double(entry.at) / 1000).formatted(date: .omitted, time: .standard))
                    if let status = entry.status {
                        Text(ConversationLog.statusText(status, lang: lang))
                    }
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    static func symbol(for kind: SessionLogKind) -> String {
        switch kind {
        case .instruction: return "person.fill"
        case .agentSay: return "bubble.left.fill"
        case .plan: return "list.bullet"
        case .action: return "cursorarrow.click"
        case .outcome: return "checkmark.circle"
        case .confirmation: return "hand.raised"
        case .veto: return "nosign"
        case .injectionAlert: return "exclamationmark.shield"
        case .takeover: return "pause.circle"
        case .note, .unknown: return "info.circle"
        }
    }
}
#endif
