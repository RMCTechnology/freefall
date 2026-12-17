# Gateway load and latency report

Real gateway (`services/gateway`) in one Node 22 process with mock models, driven by N simulated clients
(`tools/sim-client`) looping the eval benchmark tasks. Machine: 4 cores, 16 GB; the gateway, the mock models and
all clients share ONE event loop, so the CPU and loop-lag figures include client work. Raw per-level tables are in
`results/*.md`; this file is the summary.

## Method and limits

- Clients: 10, 50, 100, 200 (400 for the breaking point). Each loops autonomous benchmark tasks (opens its own
  user and session, instruction spoken with synthetic audio and scripted STT, or typed; 50/50), 30% of tasks get a
  connection drop plus resume, 20% a barge-in. Mock planner: 150 ms TTFT plus 8 ms/token (configurable).
- Gateway overhead = measured latency minus the mock planner's own time, split before the model call and after
  the last token. Samples spanning a scripted `request_frames` turn (agent waits 1.5 s for frames the sim client
  never streams) are excluded and counted; samples across drops/barge-ins are excluded.
- Correctness: every task checks its expected outcome; per-session markers (`LTMK-<user>-<iter>`) are scanned for
  in every planner prompt and every client message to detect cross-session leakage. The scan itself is shown to
  be sensitive (own marker seen in 1271/1513 prompts at 10 clients).
- Limits: loopback only (no network latency, TLS, real STT/TTS/LLM); single process (not a multi-node test);
  client simulation steals CPU from the gateway (profile below estimates the split); the eval ScriptedPolicy is an
  oracle that races with barge-in, which the harness works around; default storage is SQLite (`node:sqlite`,
  synchronous). Event-loop lag figures have the 10 ms histogram resolution subtracted.

## Results, default storage (SQLite), 30 s per level

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 258 / 258 | 175 / 205 | 6 / 20 | 175 / 214 | 6 / 29 | 46 | 24.5 / 71.3 | 155 |
| 50 | 718 / 718 | 267 / 626 | 34 / 411 | 264 / 351 | 35 / 106 | 96 | 66.6 / 121.0 | 177 |
| 100 | 762 / 762 | 293 / 2309 | 42 / 2082 | 285 / 369 | 43 / 97 | 98 | 70.9 / 89.9 | 186 |
| 200 | 775 / 946 | 279 / 4214 | 40 / 4001 | 279 / 383 | 42 / 115 | 98 | 68.4 / 134.8 | 203 |
| 400 | 664 / 2190 | 281 / 3096 | 39 / 2903 | 275 / 376 | 42 / 106 | 100 | 68.4 / 82.5 | 233 |

Session start / resume (socket open to session.ready), p50 / p95: 10 clients 5/16 ms and 4/10 ms; 50 clients
185/359 and 180/356 ms; 100 clients 1721/1978 and 1702/1965 ms; 200 clients about 4.4 s p50 (the sim client's
5 s handshake timeout starts failing).

Failures at 200 and 400 (172 and about 1500 tasks): all are handshake or resume timeouts (`start_failed`, resume
timeout and its knock-on). No started session produced a wrong outcome, crash, or cross-session message.

Per-level detail: `results/default-sqlite.md`. Same run before the billing fix: `results/default-sqlite-before-billing-fix.md`.

### Knee (SQLite), `results/knee-sqlite.md`

| clients | tasks ok / total | overhead first action p95 (ms) | overhead action to next p95 (ms) | CPU |
| ---: | ---: | ---: | ---: | ---: |
| 20 | 407 / 407 | 25 | 34 | 76% |
| 30 | 553 / 553 | 196 | 47 | 95% |
| 40 | 605 / 605 | 264 | 67 | 98% |

### Memory storage (no SQLite), `results/default-memory.md`

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | CPU | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 264 / 264 | 172 / 202 | 4 / 17 | 171 / 212 | 38% | 203 |
| 50 | 1047 / 1047 | 200 / 372 | 12 / 195 | 196 / 264 | 109% | 209 |
| 100 | 1208 / 1208 | 242 / 726 | 25 / 512 | 234 / 315 | 114% | 219 |
| 200 | 1254 / 1254 | 240 / 498 | 26 / 285 | 235 / 313 | 114% | 233 |

No handshake failures up to 200 clients. Plateau about 2000 tasks/min (about 7500 UI actions/min aggregate).

### Zero-latency mode (`--fast`, SQLite), `results/fast-sqlite.md`

Pure gateway plus client cost with instant mock models: 1 client first action p50 8 ms, action to next p50 6 ms
(overhead 4 ms). 10 clients 13 / 12 ms p50 at 90% CPU; 50 and 100 clients about 40 and 50 ms p50, CPU saturated
at about 100%.

## Verdict against the BRD targets

| NFR | target | measured | verdict |
| --- | --- | --- | --- |
| NFR-01 end-of-phrase to first action | p50 <= 0.8 s, p95 <= 2 s | Gateway overhead p50 <= 42 ms at every level. Total (incl. 150 ms mock model, instant mock STT) p50 175-293 ms. p95 total 205 ms at 10, 626 ms at 50 clients, 2.3 s at 100, 4.2 s at 200 (SQLite). Memory storage: p95 726 ms at 100 clients. | Met up to about 50 clients per process (SQLite); p95 broken at 100. Real STT/LLM time is not included. |
| NFR-02 action to next action | p50 <= 300 ms | p50 175-285 ms at all levels including saturated (overhead 6-43 ms); p95 <= 383 ms | Met. This path stays flat under saturation. |
| NFR-03 300 UI actions/min | per session | Per-session p50 315/min at 10 clients with a 150 ms model, 198/min at 50 (bounded by model latency and queueing); aggregate 1823/min at 10, 4967/min at 50 clients. Zero-latency mode is not model bound. | Gateway is not the limit for one session; with a real model the planner TTFT dominates. |
| NFR-06 crash-free >= 99.5% | and reconnect <= 2 s | 0 crashed or wrong sessions among started sessions at all levels. Resume p95 10 ms (10 clients), 356 ms (50), 1.97 s (100), above 5 s (200+). | Crash-free: met. Reconnect <= 2 s: met up to about 100 clients, fails beyond (queueing, not a bug). |

## Where it saturates and why

At default (SQLite) storage the process saturates at about 30 clients at this activity level (about 25 tasks/s,
one core at 95-100%). First symptom: session start and resume queueing (hundreds of ms at 50, about 1.7 s at 100,
timeouts at 200); the first-action path suffers next. The action to next action path stays at about 40 ms p50 /
100 ms p95 overhead even saturated. Throughput stops growing past about 30-50 clients; extra clients only queue.
Peak concurrent active sessions stayed at about 52-55 regardless of client count.

Bottleneck: synchronous SQLite persistence on the single event loop. `--cpu-prof`, 100 clients, SQLite, after the
billing fix (`node --expose-gc --cpu-prof ... --levels 100`; summarised with `src/profile-summary.ts`):

- CPU busy 96% of wall; gateway side 64.6%, simulated clients and harness 23.5%, unattributed (node internals,
  I/O) 11.9%. GC 5.4%.
- `packages/history` about 8.2 s of 33.5 s busy (24.5%): `saveSession` 3.28 s, `appendAudit` 1.88 s,
  `appendEntry` 1.54 s, `getSession` 0.58 s, `lastAudit` 0.57 s. Cause: `SessionHistory.append`
  (`packages/history/src/session-history.ts` about lines 158-175) does getSession, saveSession (rewrites the
  summary JSON) and appendEntry for EVERY log entry, about 16 saveSession+getSession per session, each a separate
  autocommit statement.
- `packages/billing` 1.79 s (5.3%); it was 5.13 s (15%) before the fixes below.
- `encodeJpeg` in the client simulation 3.15 s (9.4%), zod about 6%, safety about 4%.

Gateway-only capacity: with the gateway at roughly 50-65% of the one core at 50-100 clients, the gateway alone
should sustain about 1.5-2x the in-process throughput measured on memory storage (about 2000 tasks/min). Treat
this as an estimate, not a measurement: a separate-process client test would be needed.

Recommendations (not implemented, product decisions): batch or upsert history writes (one UPDATE of
last_activity instead of read-modify-write per entry); consider `synchronous=NORMAL` or a worker thread for SQLite
(durability tradeoff); cache prepared statements (billing and history call `prepare()` per call); run several
gateway processes with sticky sessions beyond about 30-50 concurrent active sessions per process.

## Memory

Sessions all drained to 0 live at <= 100 clients. Post-GC heap growth: about 2.6-2.8 KB per completed task on
SQLite storage (41 to 47 MB over about 2200 tasks, small and not fully explained; no leak found by heap diff);
about 14-15.6 KB per task with memory storage, which is the in-memory history, usage and workspace stores
retaining data by design. RSS peak 155 MB (10 clients) to 233 MB (400). At 200 and 400 clients, 21 and 78
sessions were still live after the drain: zombie sessions of clients that gave up, inside the 30 s resume
window. 4 sessions ended with reason "error" at 400 clients under handshake starvation.

## Correctness under load

Cross-session leaks (planner prompts / client messages / orphan planner calls): 0 / 0 / 0 in every run
(`results/leak-sqlite.md`: 2220 tasks at 50 clients, 100% correct outcomes, plus `leak-memory.md`). Tasks with
drop or barge-in were as correct as clean ones at every level where the session started. In `--fast` mode 0
failures in 963 barge-in tasks after the harness fixes.

## Bugs found and fixed

1. Resume sequence gap (`tools/sim-client/src/client.ts`, `#resuming` at line 190 and the guard in `send()` at
   line 457; reconnect handling around lines 362-370). A server message replayed right behind `session.ready`
   made the client send a newer seq before the buffered older ones, the gateway closed with 4102 "Sequence gap"
   and the session hung. Regression test in `tools/sim-client/test/sim-client.test.ts` (fake server; fails
   without the fix, seen [1,4,2,3,4]). This is a sim-client bug; the gateway behaved correctly.
2. Barge-in/drop turning identical re-planned action into a denial (`tools/sim-client/src/task-session.ts:59`,
   `carefulUser(task, desktop)`): effects are now counted only when the agent actually caused them on the desktop.
   Test added.
3. Billing cost on the event loop: `packages/billing/src/service.ts:102` (`applyEvent` ran a pooled `aggregate`
   scan, O(rows), on every state change; now only persists/evaluates when usage accrued) and
   `packages/billing/src/store.ts:94` (`SqliteUsageStore` lacked WAL like the other stores). addSessionUsage
   1265 to 627 ms and billing CPU 15% to 5.3% at 100 clients. Two regression tests in
   `packages/billing/test/service.test.ts`, verified failing with the fixes reverted.
4. Telemetry attributes silently dropped and log flooded (`packages/telemetry/src/attributes.ts:39-52`, HEAD bug):
   the agent runtime puts `decidedBy`, `degraded`, `speculative`, `batched`, `steps`, `inputTokens`,
   `outputTokens`, `stopReason`, `resolvedBy`, `code`, `retryable` and outcomes `cancelled`/`replanned` on spans,
   none allowlisted, so every span lost those attributes and the gateway logged `warn telemetry.rejected` about
   14 times per task (3693 per 30 s at 10 clients, about 10,500 at 50). Added to the allowlist with enum/number/
   boolean specs (free text is still rejected). Regression tests: `packages/telemetry/test/runtime-attributes.test.ts`
   and `tests/e2e/telemetry.test.ts` (a full gateway task produces zero `telemetry.rejected`). After the fix a
   loadtest run logs zero warnings. The results/*.md files predate this fix and still show the warning counts.
   `packages/agent-core/src/runtime.ts` was deliberately not edited.

Side observation, not changed: the gate treats a click on a ref absent from the gateway's perception as
reversible (no confirmation); only reachable when the model names an element the gateway has not yet received.

## Harness artifacts (not gateway bugs)

Scripted `request_frames` turns wait 1.5 s because sim-client does not stream frames periodically (excluded and
counted); the eval ScriptedPolicy reads client state directly, so the harness defers it until the client has
caught up with the gateway; client handshake timeout is 5 s, which is what "failures" at 200+ clients are.

## Rerun

```
pnpm install
node --expose-gc --import tsx tools/loadtest/src/cli.ts --levels 10,50,100,200 --duration 30 --md tools/loadtest/results/default-sqlite.md
# options: --storage memory | --fast | --ttft 150 | --voice 0.5 | --drop 0.3 | --barge 0.2 | --json out.json  (see README.md)
# profile:
node --expose-gc --cpu-prof --cpu-prof-dir /tmp/prof --import tsx tools/loadtest/src/cli.ts --levels 100 --duration 30 --warmup 0
pnpm exec tsx tools/loadtest/src/profile-summary.ts /tmp/prof/*.cpuprofile
pnpm --filter @freefall/loadtest test   # smoke test
```
