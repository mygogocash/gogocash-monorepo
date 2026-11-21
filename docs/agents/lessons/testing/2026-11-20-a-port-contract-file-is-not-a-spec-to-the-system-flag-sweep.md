# A port contract file is not a spec to the system-flag sweep

- Lesson: `audit/system-flag-source-inventory.spec.ts` counts `flagged: true` in every `.ts` file under `apps/api/src` except `*.spec.ts`, `test-support/` and `testing/` files, so a shared `*.port.contract.ts` that seeds a stored row with `flagged: true` fails `src/audit` as an unexplained writer. Seed such a row in a `testing/` helper, or store another value (`flagged: false` shows a field crossing the port just as well), and run `npm test -w gogocash-api -- --no-cache src/audit` before the push.
- Why: The withdrawal detail contract stored `flagged: true` in its exact-keys row and `src/audit` failed with `withdrawal-detail.port.contract.ts (2)`; `flagged: false` passed and kept the test's meaning, since a separate test pins that no default is filled in.
- Source: #6402 Part 6 (`admin/withdrawal-detail/withdrawal-detail.port.contract.ts`)
