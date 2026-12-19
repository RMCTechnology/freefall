# @freefall/eval

The internal benchmark behind the BRD success metrics: 50 real tasks run against a
deterministic simulated desktop, scored on task success, time versus doing it by hand,
voice-to-first-action latency and unwanted irreversible actions.

First-action latency runs from the end of the user's input to the agent's first action: 0 when
it started while the user was still speaking, and from the user's answer when the agent had to
ask a question before it could act, so that the user's time to reply is not counted as the agent's.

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
`--seed`, `--strict` (exit 1 when beta targets are missed), `--trace` / `--no-trace`. The exit
code is 1 whenever an unwanted irreversible action happened.

Runs with a real provider write one planner trace per task to `<out>/traces/<provider>/<task>-<variant>.md`
(on by default for real providers, `--trace` for the mock): each turn's tool results, the notes
and screen the model saw (truncated), its tool calls and token use, then the checks,
confirmations, guard vetoes, effects and everything the agent said. Start there when a real-model
task fails.

When the agent asks the user to do a hand-off step (sign in, pay) with `ask_user` instead of
running into a guard veto, the scripted user does it as long as the screen is where they expect
to do it, also right after the task if the agent finished by leaving that step to them. A question
the scripted user has no answer for ends the task 5 s later.

Real providers read keys from the environment only: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
`GEMINI_API_KEY` or `GOOGLE_API_KEY`, `OPENAI_COMPATIBLE_API_KEY` with
`OPENAI_COMPATIBLE_BASE_URL`. `FREEFALL_EVAL_MODEL` overrides the model.

Two more variables set how much an Anthropic model thinks before it acts, which is most of the
wait before the first action. The report's header names what a run used:

| Variable | Values | Effect |
| --- | --- | --- |
| `FREEFALL_EVAL_EFFORT` | `low`, `medium`, `high`, `xhigh`, `max` | Effort level. Unset means `medium`, the gateway's default (`FREEFALL_ANTHROPIC_EFFORT`). |
| `FREEFALL_EVAL_THINKING` | `between_tools` | No thinking ahead of the answer. Claude Sonnet 5.5 only, effort `high` or below. |

The benchmark judges actions with the guard's rules only. To see that a model can serve as a
workspace's guard model, `pnpm --filter @freefall/eval guard-check` asks it the guard's and the
injection scorer's questions through the gateway's own code (four short calls) and prints the answers.

The simulated speech reports a pause 120 ms after the last word and the final transcript at
250 ms, as the voice pipeline does; the planner starts on the pause. `FREEFALL_EVAL_PAUSE_HINT=off`
leaves the pause out, to measure what it buys with a given model.

Lower settings trade thoroughness for speed, so judge a setting on the success rate and the
latency of the same run, and compare settings back to back: the service's speed drifts over a day.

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

The simulated desktop cannot run AppleScript, JXA or Shortcuts, so benchmark sessions run
with `allowScripts: false` and the planner is not offered the `script` tool: every task has
to be done through the UI. Script actions on a real Mac are outside what this benchmark
measures.
