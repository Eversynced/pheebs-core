# @eversynced/pheebs-core

The report logic of [pheebs](https://github.com/Eversynced/pheebs), with no I/O: events in, report JSON out. The package reads no file, makes no request, reads no clock and no platform. The caller passes all of it in.

Published on npm as `@eversynced/pheebs-core`. It has no runtime dependencies. [pheebs](https://github.com/Eversynced/pheebs) builds its local report with it. What the report leaves out, and why, is in pheebs's [`PRIVACY.md`](https://github.com/Eversynced/pheebs/blob/main/PRIVACY.md).

## API

```ts
import { buildLocalReport, REPORT_SCHEMA_VERSION } from "@eversynced/pheebs-core";

const report = buildLocalReport(events, { days: 30, today: new Date(), windows: false });
```

| Export | What it is |
| --- | --- |
| `buildLocalReport(events, { days, today, windows?, gatedClassifiers? })` | The report for a list of events. `days` is the window of the judgement signals. `today` is the end of every window. `windows` says the log came from Windows, where some detectors are unverified. `gatedClassifiers` is the set of classifier versions whose prompt labels count; with none, `pushback_rate`, `refinement_to_repair`, `wholesale_accept`, `model_fit` and `repair_attribution` report `needs_classifier_gate`, and `verification_coverage` counts tool checks only. A prompt without a gated label carries no signal: it is never a pushback, a repair, a check or a challenge, so `pushback_rate` and `repair_attribution` can only read low and `wholesale_accept` only high, and each reports `with_unlabeled`, the sessions that could hold the missing part. A session with prompts but no gated label was not measured, so `pushback_rate` and `wholesale_accept` leave it out. |
| `sections.tokens` of the report | Tokens counted from Claude Code `session_token_usage` rows in the window: `by_model` (input, output, cache read, cache write, largest output first), `per_day` output, `subagent_share` of output tokens, `cache_share` (cache read over input plus cache read plus cache write, over the sessions whose every row carries all three counts, the rule `model_fit.priced.cache` uses, over Claude Code rows dated by their own day) and `sessions`. A count no row carried is a missing key, never 0. `{ enabled: false, reason: "no_usage" }` when the window holds no usage row. No dollars: prices are `model_fit.priced`. |
| `judgement_signals.verification_coverage.review_pass` | `sessions`, the sessions with an AI edit in the window, and `reviewed`, those of them that ran a review sub-agent (`role = review`) after an edit in the same session. A review in another session is not linked to the work. A session is left out, because it could not show a review, unless at least one of its rows carries a `version` and every `version` it carries is 0.8.0 or later, the first client to record `role`. Absent when no session is left, so it is never 0 of 0. Optional in v2, like `sections.tokens`. |
| `pricedFit(events, { days, today, gatedClassifiers, prices })` | Model fit in dollars, also under `model_fit.priced` of the report when `buildLocalReport` gets `prices`. `prices` is `{ pricer, asOf }`: `pricer(model, day, tokens, bound)` returns the USD cost or `undefined` when it cannot price the model. A model priced by tier answers its lowest tier for `"low"` and its highest for `"high"`; core prices what ran at `"low"` and a cheaper candidate at `"high"`, so a saving on a tiered model is a lower bound. `asOf` is the day the prices were current (stale after 45 days). Under `priced`, `sessions_by_recommended_class` counts the sessions `model_fit` judges, whether or not they can be priced, by the cheapest class (`small`, `medium`, `large`, `frontier`) that handles the largest scope of its `task` and `repair` prompts; a class with no session has no row, and the key is left out when none was judged. `effort_suggestions` counts the sessions judged `over_provisioned` in which any event carries an `effort` of `xhigh` or `max`, whether or not they can be priced; it is left out when no session in the window carries an `effort`, so a 0 means effort was recorded and no session qualified. `cache` holds `hit_share` (cache reads over input, reads and writes) and `share_of_cost` (only over sessions the pricer could price), both over the sessions whose usage rows carry an input, cache read and cache write count, and is left out when none does, and `scope_distribution` counts the gated prompts by task scope; each is left out when it has no denominator. Core holds no price data. |
| `teamJudgement(events, { days, today, gatedClassifiers, withheld })` | A team's `judgement_signals` section. `events` maps each developer's handle to their own rows, and each developer is read through their own `buildLocalReport`. `signals_by_engineer` has one row per named developer with the values of their own report and a median per signal once three named developers have one; `median_movement` is that median per UTC week; `repair_attribution` sums the counts of every named developer, including one whose own report answers a reason, so a repair-heavy session without model usage counts as `unread`; it is `insufficient_data` rather than zeros when no named developer has a gated label. `wholesale_watch` sums unchallenged over total, in lines and in sessions, for this window and the `days + 1` days before it, over the sessions each developer's own `wholesale_accept` reads, with this window's repos (not `local/` or `unknown` ids) by unchallenged lines, and `verification_requested_never_ran` counts this window's labeled edited sessions, of any tool, that asked for a check and ran none. A withheld developer is in none of its figures; `dollar_savings` needs `prices`, the same `{ pricer, asOf }` as `pricedFit`, and is `not_implemented` without them. It puts every session a named developer sent a prompt in, inside the window, into `complete`, `incomplete`, `no_telemetry` or `unpriced`, and over the complete ones reports `spend`, `opportunity` (what over-provisioned sessions would have saved on the class their work was sized for, sign kept) and sessions by the class that ran and the class sized for, under `basis`. `dollar_savings` needs `prices`, the same `{ pricer, asOf }` as `pricedFit`, and is `not_implemented` without them: it puts every named developer's prompted session of the window in one of `complete`, `incomplete`, `no_telemetry` or `unpriced`, the first it fails, and over the complete ones reports `spend`, what a model of the class the work was sized for would have saved (`opportunity`, from over-provisioned sessions only, sign kept), and sessions by class that ran and by class sized for, each dollar figure under `basis`; it is `insufficient_data` without such a session by a named developer in this window. A developer `withheld` returns true for is never a row, never in a median and never in the repair sum, so their work cannot be dated by moving `days`; `engineers_withheld` counts every one of them. Consent is the caller's. |
| `REPORT_SCHEMA_VERSION` | The version of the report's JSON shape, a string. |
| `GATED_SHIP_SEQUENCE` | The regex a reader applies to a `command_sequence` to find a test-gated ship. |
| Types | `LocalReport`, `RepertoireSection`, `JudgementSignals`, `ReportOptions`, `Competency`, and the state types. |

`events` is untrusted input: a row of the wrong shape is skipped, never thrown on. The same events and options always give the same report, byte for byte. The input is not changed.

## Privacy

The report holds counts, shares and state names. It carries no path, prompt text, source or command string, and a test checks that fields of that kind on the input never reach the output.

## Report schema

[`schema/local-report.schema.json`](./schema/local-report.schema.json) describes the report (JSON Schema 2020-12). It is also exported as `@eversynced/pheebs-core/schema/local-report.schema.json`.

The version is `x-schema-version` in that file and `REPORT_SCHEMA_VERSION` in code. It is not a key of the report, so a report stays identical for the same events.

`sections.tokens` was added in 0.4.0 and is optional in v2, so a 0.3.0 report without it still conforms; the builder always emits it. It was added under v2 without a bump, as were `model_fit.unsized`, `verification_coverage.review_pass`, `model_fit.priced.sessions_by_recommended_class` and `model_fit.priced.effort_suggestions` after it: reports from before each predate it, and a report carrying one is not valid against the schema before it.

**Bump rule.** Change the version, the constant and the schema together when a key is added, removed, or changes meaning, or when a value that was allowed stops being allowed. A key that appears only in a case it did not before counts as added. A change to a number's value under the same meaning is not a schema change. A test fails when the constant and the schema disagree, and when the golden report stops conforming.

Commits follow [conventional commits](https://www.conventionalcommits.org/); releases and the changelog are generated from them by release-please.

## Complete session

`model_fit` gives a verdict only for a complete session. A session is dated by its first event and read whole. It is complete when all of these hold:

| Condition | Rule | When it fails |
| --- | --- | --- |
| Labels | Every prompt carries a gated label: a `classifier_version` in `gatedClassifiers` and a `prompt_intent`, and there is at least one. | The session counts in `unsized`. |
| Scope | Every `task` and `repair` prompt carries one of the four scopes, and at least one such prompt exists. `unclassified` is a label the classifier returns on purpose: it needs no scope and sizes nothing. | A missing scope counts in `unsized`; no such prompt, in `undecided`. |
| Usage present | At least one `session_token_usage` row with a model. | `undecided`. |
| Model known | Every model that ran has a class, read through its canonical name: its row in core's table, else its Claude family (`claude-haiku-*` small, `claude-sonnet-*` medium, `claude-opus-*` large, `claude-fable-*` frontier). | `undecided`. |

A session that fails Labels, or has a `task` or `repair` prompt with no scope, counts in `unsized` whatever else it lacks. When no session in the window has a gated label, or none has usage, `model_fit` is unavailable with `needs_classifier_gate` or `no_usage`, and nothing is counted.

`priced.savings` also needs a price, and only for a complete session that ran above its work, so that a cheaper candidate class exists. The pricer must price what ran and every cheaper candidate on the session's day, or the session counts in `priced.unpriced`.

In the report, `priced` sits inside `model_fit` and appears only once one session is judged. Within it, `cache` is not limited to complete sessions: it reads every session whose usage rows all carry input, cache read and cache write counts: `hit_share` needs only those counts, and `share_of_cost` also a price. `scope_distribution` counts each prompt with a scope under a gated `classifier_version`, on the day it was asked.

## Development

```bash
npm install
npm run lint
npm run typecheck
npm test
npm run build
```

`tsconfig.json` lists no ambient types, so importing a Node module fails to compile. `test/fixtures/local-report-golden.json` is the output of `pheebs insights --local --json` for the rows in `test/report.test.ts` with the clock frozen; it changes only when a number is meant to change.

## License

Apache-2.0
