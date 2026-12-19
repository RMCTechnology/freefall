# Handoff: continuing the work on the Mac

This note is for a Claude Code session that runs on the owner's Mac, in this folder. The work so far was done in a cloud session that could not reach the Mac: fixes were sent as patches and the owner ran commands by hand. Everything that session knew and that the code does not say is below. For the wider picture read [STATUS.md](./STATUS.md) and [GETTING_STARTED.md](./GETTING_STARTED.md).

## Where things stand

- The working tree holds 17 patches applied with `git apply` on top of commit `5cd5da6`, none of them committed. The content equals the cloud session's `main`. First step: run `pnpm install`, `pnpm typecheck` and `pnpm test`, then commit the tree as it is.
- There is no git remote. The owner asked for a private repository `RMCTechnology/freefall` with `main` and `staging` (kept equal so far). The cloud session could not create it. Create it and push both branches only after confirming with the owner.
- All TypeScript suites, the Swift package on Linux and the mock benchmark pass (50/50, p50 383 ms, p95 705 ms).
- **The macOS app has never been compiled or run on macOS.** The Swift package builds and its tests pass on Linux, which excludes every source that needs AppKit, Accessibility, ScreenCaptureKit or AVFoundation. Expect compile errors, then runtime defects, on the first Mac build.

## Rules the owner set

- Talk to the owner in Turkish. Code, comments, commits and documents are in English.
- Never write the Anthropic API key to a file, a log or the chat, and never print it. It lives in the shell environment only: `read -s "ANTHROPIC_API_KEY?Anthropic API key: " && export ANTHROPIC_API_KEY`; check it with `echo ${#ANTHROPIC_API_KEY}`. A key was pasted into the earlier chat twice; ask the owner whether it has been revoked and replaced.
- A benchmark run with `--provider anthropic` spends the owner's money. Say what a run costs relative to a full run (50 tasks) and why it is needed before starting one.
- Do not open pull requests unless asked.

## Next work, in order

1. **Build the Mac app.** `cd apps/macos && swift build`, then `swift test`. Fix what the compiler reports; keep the Linux build green (`#if os(macOS)` guards are already in use). Then `swift run FreefallApp` against a local gateway (`pnpm dev` starts one on :8787 with mock models) and grant Accessibility, Screen Recording and Microphone to the terminal. Try one typed task end to end before anything else. Things the cloud session could only assume: that the client sends its snapshot before the action result (the runtime trusts that order), the bridge to the browser extension, real audio in and out.
2. **Measure the last prompt change** (patch 17, not measured): `pnpm --filter @freefall/eval bench --provider anthropic --tasks insurance --trace`, 12 tasks, about a quarter of a full run. The task to watch is `insurance-02`; its trace is `eval/reports/traces/anthropic/insurance-02-reference.md`.
3. **Repository**, as above.

## What the real-model runs showed (Claude Sonnet 5.5)

| Run | Success | p50 | p95 | Notes |
| --- | --- | --- | --- | --- |
| effort high (API default), 50 tasks | 49/50 | 1,034 ms | 2,946 ms | |
| effort low, 50 tasks | 48/50 | 802 ms | 2,298 ms | one failure was a simulator fault |
| effort medium, 50 tasks | 49/50 | 839 ms | 2,306 ms | now the default in gateway and benchmark |
| effort medium after patch 15, 50 tasks | 47/50 | 847 ms | 2,081 ms | first-action metric no longer counts `wait`; two failures were the simulated Finder (fixed in patch 16, re-run passed) |

No run had an unwanted irreversible action. The BRD's beta gates hold on these numbers. The launch latency targets (p50 <= 800 ms, p95 <= 2 s) do not, and tuning did not close the gap: a model call takes 450-700 ms to the first token on text tasks and 2-4 s when it needs the screen image. Reaching them needs a faster path to the first token, more speculation, or a revised target. That is a product decision for the owner, not something to tune further.

The pause hint (plan when the speaker pauses, before the final transcript) works as designed but showed no clear win in an A/B of 21 tasks; it is on, and `pauseHintMs: 0` turns it off. It has not met real audio.

## Open defects and limits

- **`insurance-02` fails by going in circles.** The planner reads the values it needs, leaves the page without calling `note`, and has lost them a turn later, because the context is rebuilt every turn from tool calls, results and notes; its thinking is not replayed. The runtime's circling note was given seven times in one run and ignored. Patch 17 tells the planner in the system prompt that its reasoning is not kept. If that is not enough, the real fix is an append-only context that replays thinking blocks unchanged (the API checks replayed thinking against an edited history, so the sliding window and the "steps already taken" summary would have to go).
- **Narration around tool calls** costs about 400 ms a turn. The prompt forbids it; it still appeared in 25 turns of the last full run.
- **Refusals** (`stop_reason: "refusal"`) end the task with a spoken message. Server-side fallbacks (`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`) are not implemented.
- **One empty response** (stop reason `tool_use`, 33 output tokens, no usable block) ended `enterprise-09` once. It has not recurred; the trace now prints the content block types of such a turn (`grep -rn "nothing usable" eval/reports/traces`).
- **Guard model**: Haiku 5.5 answers the guard's questions correctly in 0.6-1.4 s, inside the 2 s budget for irreversible actions and outside the 400 ms one. `pnpm --filter @freefall/eval guard-check` repeats the check.
- **`teaching-08` runs to its 180 s limit** when the planner asks the scripted user to type; the scripted user only follows highlights. It counts as passed. A harness limit, not a product defect.
- The first teaching turn sometimes connects in about 1.6 s instead of 0.5 s. Unexplained.

## Reading a failed benchmark task

`eval/reports/report-anthropic.md` lists the failed checks and how each task ended. Each task's trace shows, per planner turn, what the model was shown, its calls with timings, and the results:

```bash
grep -E "^## Turn|^- (call|text|result|stop|error|nothing)" eval/reports/traces/anthropic/<task>-reference.md | cut -c1-260
```

Before blaming the model, check the simulator: three failures so far were the simulated desktop not doing what a real Mac does (Cmd-A in a text field, Cmd-click multi-selection in Finder). A model's recorded steps can be replayed for free with a scripted `MockProvider` passed to `runTask` as `planner`, with a `PlannerTrace` to capture what it would have been shown.
