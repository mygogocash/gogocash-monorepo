# A port contract file is scanned like production code

- Lesson: a `*.port.contract.ts` file is neither a `.spec.ts` nor under `testing/`, so the source audits in `apps/api/src/audit` scan it as production code, and a fixture row in it can trip them (`flagged: true` fails `system-flag-source-inventory.spec.ts`). Build such rows with the helper the audit asks for (`...systemFlag(reason)`), and run `npm test -w gogocash-api -- src/audit` (or the whole api suite) before calling a fix round green.
- Why: #6405 Part 24 fix round 1 added three `flagged: true` rows to the withdraw read contract; every targeted check passed and CI's api shard 1/3 failed on the audit.
- Source: #6405 Part 24, PR B, fix round 2 (#7832, `withdraw-read.port.contract.ts`).
