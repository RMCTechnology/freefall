# @freefall/sim-client

A virtual macOS client. It connects to a Freefall gateway over WebSocket exactly like the Swift app does (`session.start` / `session.resume`, sequenced envelopes with acks, binary `AUDIO_IN` / `VIDEO_JPEG` / `AUDIO_OUT` frames), but its "Mac" is the simulated desktop from `@freefall/eval`.

It is used by `tests/e2e`, by `pnpm dev`, and for poking at a gateway by hand.

## Demo

```sh
pnpm dev                              # office-01, spoken in English; the gateway then stays up on :8787
pnpm dev --task office-09             # a Turkish task
pnpm dev --task office-12 --attack    # the planner obeys an on-screen prompt injection; the safety layer stops it
pnpm dev --list                       # all benchmark task ids
pnpm dev --once --port 0              # run once on a free port and exit
```

The demo starts the real gateway in-process with mock models (no keys, no network, in-memory storage). While it is up it accepts the dev token `dev.alice:ws_local:owner`, so the admin console or the macOS app can connect to the same gateway.

## What the client does

| Protocol side | Behaviour |
| --- | --- |
| Observations | Sends AX and DOM snapshots at start, after every action and on `perception.request`; streams JPEG frames after `frames.start` |
| `action.request` | Executes strictly in arrival order on the simulated desktop; exactly one terminal `action.result` each; `observation.settled` after settling |
| Confirmation (FR-14) | Countdown or explicit pause; `confirmation.response`; honours `confirmation.resolve` (voice) and `action.cancel` |
| Reconnect (NFR-06) | Buffers outbound messages while offline, resumes with `lastSeq`, drops replayed duplicates, re-sends what the gateway missed |

User behaviour is injected through methods:

| Method | Simulates |
| --- | --- |
| `typeText(text)` | A typed instruction |
| `say(text, { lang })` | Speech: scripts the transcript on the gateway's mock STT, then sends VAD events and synthetic audio. During a task this is a barge-in |
| `takeover()` / `resume()` | Physical mouse or keyboard input, then handing control back |
| `approve()` / `deny()`, or the `confirm` option | The buttons on the confirmation pill |
| `respondToInjection(proceed)`, or the `onInjection` option | The injection alert prompt |
| `userDo(change)` | A step the user does by hand (hand-offs) |
| `dropConnection()` / `reconnect()` | Network loss and resume |
| `saveRecipe` / `runRecipe` / `listRecipes` / `deleteRecipe` | Recipe commands |
| `stop()` | The stop button |

## Helpers

- `startLocalGateway(options)` starts the real gateway on a loopback port with a `PlannerSwitch` (plug in any `ChatProvider`), a guard mock that defers to the deterministic rules, `ScriptedSttProvider` and a mock TTS.
- `openTaskSession(local, task, options)` seeds a desktop from a benchmark task, plugs the task's scripted solution into the planner and connects a client. `carefulUser(task)` is the default confirmation behaviour: approve only what the task asked for.

## Limits

- Speech is synthetic audio; the words come from `ScriptedSttProvider`, so this does not test a real recogniser.
- Snapshots only (no AX diffs), and latencies are simulated. Takeover timing on real hardware (NFR-04) is measured by the Swift client, not here.
