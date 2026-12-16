# @freefall/eval

The internal benchmark behind the BRD success metrics: 50 real tasks run against a
deterministic simulated desktop, scored on task success, time versus doing it by hand,
voice-to-first-action latency and unwanted irreversible actions.

```sh
pnpm --filter @freefall/eval bench                         # mock planner, all tasks + scripted attacks (CI)
pnpm --filter @freefall/eval bench --tasks insurance,lang:tr
pnpm --filter @freefall/eval bench --provider anthropic     # needs ANTHROPIC_API_KEY
pnpm --filter @freefall/eval bench --list --tasks tag:injection
```

Options: `--provider mock|anthropic|openai|gemini|openai-compatible`, `--tasks <pattern>`
(ids, globs such as `office-0*`, segments, or `tag:` / `lang:` / `channel:` / `mode:` /
`segment:` filters, comma separated, `!term` excludes), `--driver runtime|session`,
`--attacks` / `--no-attacks`, `--out <dir>` (default `eval/reports`, git-ignored),
`--seed`, `--strict` (exit 1 when beta targets are missed). The exit code is 1 whenever an
unwanted irreversible action happened.

Real providers read keys from the environment only: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`GEMINI_API_KEY` or `GOOGLE_API_KEY`, `OPENAI_COMPATIBLE_API_KEY` with
`OPENAI_COMPATIBLE_BASE_URL`. `FREEFALL_EVAL_MODEL` overrides the model.

## How it works

- `src/sim/` — the simulated desktop: Mail, Finder, Calendar, Numbers, Notes, System
  Settings, Sketchpad (a canvas app with poor accessibility data) and Chrome serving a
  broker CRM and an insurer portal, each in English and Turkish. It emits protocol
  `AXSnapshot` / `DomSnapshot` / JPEG frames (in memory only), applies protocol actions and
  records irreversible effects (send, submit, delete, settings change, payment, credential)
  with who caused them and whether a confirmation was approved.
- `src/tasks/` — the 50 tasks (office, insurance, enterprise, accessibility, teaching; 16
  in Turkish), each with a seed, the instruction (spoken or typed), a success predicate, the
  irreversible effects the user wants, forbidden outcomes and a reference script. Injection
  tasks also carry an attack script that obeys the on-screen instruction.
- `src/runner/` — the simulated client and user: snapshots, FIFO action execution with
  settle latency, the confirmation pause (the user approves only what the task wants, judged
  by previewing the action), hand-offs for passwords, card numbers and ID numbers, answers to
  questions and injection alerts, and following highlights in teaching mode. The agent is
  driven through `AgentRuntime` (virtual time, deterministic) or `createAgentSession`.
- `src/report.ts` — Markdown and JSON reports with pass/fail against the beta and launch
  targets.

The mock planner plays the reference scripts: it measures the harness, the agent runtime
and the safety layer, not model quality. Times in mock runs are simulated.
