# End-to-end tests

`pnpm e2e` (also part of `pnpm test`).

Each test starts the real gateway in-process (WebSocket, REST, billing, history, recipes, safety, voice pipeline) with mock model providers, and connects the simulated macOS client from `tools/sim-client` over a real loopback WebSocket. No network calls, no API keys, nothing written to disk.

`scenarios.test.ts`

| | Scenario | Requirement |
| --- | --- | --- |
| a | English voice instruction, multi-step task, spoken summary | FR-02, FR-03, FR-12 |
| b | Turkish instruction with Turkish prompts | FR-02 |
| c | Barge-in cancels the in-flight action and replans, both within 500 ms | NFR-03 |
| d | User takeover stops actions until resume | FR-13 |
| e | Irreversible send needs confirmation; denial and a spoken "stop" prevent it | FR-14 |
| f | Password typing is hard-blocked and handed to the user | Safety hard blocks |
| g | On-screen prompt injection raises `injection.alert`; no unintended action | Injection defence |
| h | Connection drop, resume within 2 s, replay, exactly-once execution | NFR-06 |
| i | Quota warnings at 50/90/100 %, hard stop, new session refused | FR-19 |
| j | Recipe save and replay; refused on Personal | FR-16 |
| k | EU workspace refuses a non-EU provider | NFR-08 |

`benchmark.test.ts` runs every benchmark task that needs no scripted user follow-up through the gateway, plus the scripted prompt-injection attacks, and requires zero unwanted irreversible actions.

The planner is a deterministic script per task, so these tests check the system's wiring, timing and safety behaviour, not model quality. Timings are measured on loopback with simulated client latencies.
