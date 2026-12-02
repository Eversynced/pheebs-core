# AGENTS.md

`@eversynced/pheebs-core` is the pure report logic of [pheebs](https://github.com/Eversynced/pheebs): events in, report JSON out. Read the pheebs [`AGENTS.md`](https://github.com/Eversynced/pheebs/blob/main/AGENTS.md) and [`CONTRIBUTING.md`](https://github.com/Eversynced/pheebs/blob/main/CONTRIBUTING.md) for the invariants and the comment rules; they apply here unchanged.

Rules specific to this package:

- **No I/O.** No `node:` import, no dependency, no clock, no platform check. The caller passes `today` and `windows`. `tsconfig.json` lists no ambient types so a Node import fails to compile, and a test checks the imports.
- **No content in the output.** The report holds counts, shares and state names. Never a path, prompt text, source or command string.
- **The report is byte-stable.** `test/fixtures/local-report-golden.json` changes only when a number is meant to change.
- **Schema changes bump the version.** Change `REPORT_SCHEMA_VERSION` and `x-schema-version` together, per the README.
- **Absent is not zero.** A key stays unset where a `0` would be indistinguishable from "not measured".

Gate: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`. Commits are semantic; release-please reads them.
