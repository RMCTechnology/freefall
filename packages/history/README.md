# @freefall/history

Session text log (FR-17), hash-chained audit log with export (FR-20), retention and GDPR export and erasure. Text only: screen frames and audio are never stored (NFR-07). Implements the `HistoryStore` and `AuditSink` ports.

```ts
import { createHistoryService, SqliteHistoryStorage } from "@freefall/history";

const h = createHistoryService({ storage: new SqliteHistoryStorage("history.db") });
await h.history.append(entry);   // session log
await h.audit.record({ /* AuditRecord, content-free */ });
```

| Module | Purpose |
| --- | --- |
| `session-history.ts` | `SessionHistory`: append, list, read, delete one session or all (`deleteSession(userId, sessionId, { workspaceId? })`, `deleteAll(userId, { workspaceId? })`) |
| `audit-log.ts`, `chain.ts` | Append-only audit log with a hash chain for tamper evidence; chain verification |
| `export.ts` | JSONL and CSV audit export |
| `redaction.ts` | Redaction applied before anything is stored (secrets, card, bank and ID numbers) |
| `retention.ts` | Per-workspace retention (`historyDays` 30, `auditDays` 365, `flaggedDays` 180 by default; 0 history days = off) and the purge job |
| `privacy.ts` | GDPR data export and erasure |
| `memory-storage.ts`, `sqlite-storage.ts` | Storage backends |

Sessions flagged by safety checks are kept for review (`flaggedDays`) even after the user deletes them; this is by design and is described in the DPIA draft. Retention settings are held per gateway process.

```sh
pnpm --filter @freefall/history test
```
