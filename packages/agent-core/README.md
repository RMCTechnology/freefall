# @freefall/agent-core

The real-time plan/act loop: a streaming tool-calling planner, barge-in and
takeover handling, and a guarded action pipeline. Requirements covered: FR-03,
FR-08 (settle-aware sequencing), FR-09, FR-10, FR-12, FR-13, FR-14, FR-15,
NFR-01, NFR-02, NFR-03, NFR-12.

## Pieces

| Export | What it is |
| --- | --- |
| `AgentRuntime` | Pure, transport-agnostic loop. `handle(event)` in, `onCommand(listener)` out. Time comes from an injected `Clock` and `TimerHost`. |
| `createAgentSession(ctx, out, deps, options?)` | The `AgentSession` port for the gateway. Maps protocol messages and voice events to runtime events, commands to `out.send`, and the runtime hooks to the usage, history, audit and telemetry ports. |
| `Planner` | One streaming model turn at a time; surfaces each tool call as soon as its arguments are complete. Accepts a `ChatProvider` or the `LlmProvider` port. |
| `ActionGate` | classify -> hard block -> deterministic guard -> optional injected guard within a budget -> confirmation policy. |
| `guardChatFn`, `injectionModelFn`, `guardEnrich` | Glue for `@freefall/safety`: build `LlmGuard`'s chat function and the injection scorer from a chat model; forward focus and injection context through `createActionGuard({ enrich })`. |

## Behaviour in one page

- **Speed.** The first action is dispatched while the model is still streaming.
  Planning starts on a stable partial transcript; only a harmless first step
  (launch, navigate, click, scroll) may run before the instruction is final.
  Consecutive reversible edits marked `settle=false` are pipelined without
  waiting for settle; everything else waits for the previous `action.result`.
- **Barge-in.** `speech.start`, a first partial, or typed text during a task
  aborts the model stream and sends `action.cancel` in the same tick.
  Short control utterances (`stop`, `dur`, `iptal`, `vazgeç`, ...) cancel the
  task; anything else is a correction and triggers `plan.update{barge_in}`.
- **Takeover.** `user.takeover` cancels everything and no action is emitted
  until `user.resume`. In teaching mode the user's input is progress instead.
- **Gate.** Hard blocks and rule blocks are final. An irreversible action is
  never dispatched without `requiresConfirmation` (3 s floor), whatever an
  injected guard answers. If that guard overruns its budget, irreversible
  actions are blocked and read/reversible ones use the deterministic verdict.
- **Confirmation.** The client runs the countdown. Speech during a countdown
  withdraws the request until the user's words are known. No answer means the
  action did not happen.
- **Injection.** New screen text is scanned before any action is gated. A hit
  emits `injection.alert`, stops the task and waits for the user; actions that
  use values from flagged text need an explicit yes.
- **Failure handling.** Stale ref -> one retry with a fallback point
  (reversible actions only) -> fresh snapshot and replan. Turn, action,
  failure and repeat limits end the task with a spoken status in EN or TR.

## Wiring (gateway)

```ts
import { createAgentSession, guardChatFn, guardEnrich } from "@freefall/agent-core";
import { LlmGuard, createActionGuard } from "@freefall/safety";

const guard = createActionGuard({
  enrich: guardEnrich,
  model: new LlmGuard({ complete: guardChatFn(router.resolve(workspace, "guard")) }),
});
const session = createAgentSession(ctx, out, { ...deps, guard });
```

Tests run on fake timers with `MockProvider` scripts: `pnpm --filter @freefall/agent-core test`.
