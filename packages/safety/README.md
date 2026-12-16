# @freefall/safety

The release-gating safety layer: action classes, hard blocks, the confirmation
policy engine (FR-14), the real-time guard and the prompt-injection defence.
Everything is deterministic except the optional guard/injection models, which
are injected as plain functions (no provider dependency).

## Wiring (gateway / agent-core)

```ts
import { createActionGuard, createInjectionDetector, LlmGuard } from "@freefall/safety";

const guard = createActionGuard({
  // Optional second stage. `complete` is any chat-completion function.
  model: new LlmGuard({ complete: async ({ system, user, maxTokens }, signal) => callGuardModel(system, user, maxTokens, signal) }),
  lang: (input) => sessionLang(input.sessionId),
  enrich: (input) => ({ focused: focusedElement(input.sessionId), injectionFlagged: hasOpenInjectionAlert(input.sessionId) }),
});
const injection = createInjectionDetector();
// AgentDependencies: { guard, injection, ... }
```

`guard.evaluate(input)` returns a `GuardVerdict` (a superset of the protocol's
`GuardDecision`):

| verdict | meaning | what agent-core does |
| --- | --- | --- |
| `allow` | read or reversible, nothing suspicious | send `action.request` |
| `confirm` | irreversible, or derived from flagged screen text | `action.request` with `requiresConfirmation`, `confirmationMode`, `confirmationSeconds`; speak `buildConfirmationPrompt(...)` |
| `block` | hard block, policy, user said no, model veto, or guard unavailable for an irreversible action | `guard.veto` with `reason`, `ruleId`, `riskCategory`, `handoff` |

## Guarantees

- An irreversible action is never returned as `allow`; the floor is a 3 s
  countdown and no policy or app rule can lower it.
- Credential, payment, trade and CAPTCHA actions are always `block` with
  `handoff: true`; no policy, user request or model answer lifts them.
- The guard model can only make a verdict stricter. On timeout, error or an
  unparsable answer: irreversible actions are blocked (fail closed),
  read/reversible ones keep the rule verdict and a `GuardEvent` is emitted
  (fail open with logging).
- Screen text (labels, context, page text) is data: it can raise the risk of
  an action, never lower it, and is quoted with `wrapScreenText` in prompts.

## Modules

| File | Exports |
| --- | --- |
| `classify.ts` | `classifyAction`, `classifyLabel`, `checkHardBlock`, `canonicalChord` |
| `hard-blocks.ts` | `HardBlock`, `hardBlock`, `findInputHardBlock`, `sensitiveFieldKind`, `isCaptchaText` |
| `validators.ts` | `luhnValid`, `isCardNumber`, `isIban`, `isTcKimlik`, `isUkNino`, `isUsSsn`, `findSensitiveData` |
| `scripts.ts` | `classifyScript`, `classifyUrl`, `isReadOnlyAppleScript`, `isReadOnlyJxa` |
| `confirmation.ts` | `resolveConfirmation`, `sanitizeConfirmationPolicy`, `buildConfirmationPrompt` |
| `intent.ts` | `assessIntent` |
| `guard.ts` | `RuleBasedGuard`, `LlmGuard`, `createActionGuard`, `GuardModel`, `GuardRequest`, `GuardVerdict` |
| `injection.ts` | `detectInjection`, `createInjectionDetector`, `wrapScreenText`, `SCREEN_TEXT_PREAMBLE`, `actionDerivesFromText` |
| `redact.ts` | `redact`, `redactText`, `redactDeep`, `containsSecrets` |
| `lexicon.ts`, `apps.ts`, `roles.ts`, `text.ts` | EN/TR keyword tables, app groups, role predicates, text folding |
