# An env step filter in a recorded app spec must focus its steps

- Lesson: in a `useRecordedApp` spec, `checkEveryStepReplayed` (`apps/api/src/test-support/recorded-boot.ts`) excuses unreplayed recordings only when Jest itself reports a narrowed run: `-t`, or a focused test while `CI` is unset. Steps that an env filter declares with `it.skip.each` do not count, so a one-step run passes its step and then fails the suite on "No step replayed ...". Declare the chosen steps with `it.only.each` (and the rest with `it.skip.each`) only while the filter is set; unset, use plain `it.each`, so a full run still requires every recording.
- Why: #6468 Part 10a copied the env filter from the Part 9b spec, which runs on `recordedServiceCalls`, whose `unreplayed()` does excuse skipped steps. The first two-step re-record run of the app-based spec ended `2 passed` with `Test suite failed to run`.
- Source: #6468 Part 10a (PR A, `apps/api/src/support-inbox/support-inbox-p10a.recorded.mongo.spec.ts`)
