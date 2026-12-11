# Pin the clock in tests that reach a rule the server clock switches

- Lesson: When code decides by the server clock against a fixed instant (for example `taskBrandsOnlyAt(now)` in `GET /offer/extra-point` when there is no current quest), every existing test that reaches that path without its own clock starts failing at that instant, on `main` and on every PR. Pin those describes with clock-only fake timers (`jest.useFakeTimers({ now, doNotFake: [every timer but Date] })`, as `useRecordedApp` does; jest 30 then fakes `Date` and, with it, `Intl` and `Temporal`, while timers and promises stay real), and prove it by running the touched folders once with the clock moved past the switch.
- Why: In PR #7962 round 2, three `offer.service.spec.ts` tests read the real clock with no quest, so the API Jest job would have gone red from 2026-12-31T17:00:00Z. CI could not see it before that date.
- Source: PR #7962
