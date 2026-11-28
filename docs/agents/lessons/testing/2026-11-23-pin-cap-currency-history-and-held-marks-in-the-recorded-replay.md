# Pin cap-currency history and held marks in the recorded replay

- Lesson: A recorded catalogue replay has to call `capCurrencyMismatchFor` with a real `brand_terms_versions` reader for a purchase inside the history window and for one before it, and it has to report a held currency whose entry is already saved, whose email is already sent, and whose alert comes back `failed`. The unit spec's stand-in reader and `matchedCount: 1` writer are not what the recording review replays.
- Why: An earlier round-2 check on PR #6895 applied five mutants in `cap-currency-guard.ts` (history read always null, purchase-before-history guard removed, `entryDone` skip removed, `emailDone` skip removed, alert status always true) and the 38-step replay still passed.
- Source: #6895 Fix round 2 (#6398 Part 7a)
