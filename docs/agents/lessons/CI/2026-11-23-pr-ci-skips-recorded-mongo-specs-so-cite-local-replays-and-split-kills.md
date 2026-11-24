# PR CI skips *.mongo.spec.ts, so cite local replays and separate CI vs Mongo mutant kills

- Lesson: A green `CI gate` on a PR never replays `*.mongo.spec.ts` (`test:ci` skips them without `QA_LOCAL_MONGO_URI`; only `mongo-recorded-nightly.yml` runs them). Cite local `Tests:` lines and re-record diffs as replay proof, and record separately which mutant kills happen only on MongoDB.
- Why: On #6890, #6907, and #6935, PR CI was green while unrecorded routes and Mongo-only cap mutants (such as V12) were only caught locally or a night later.
- Source: #6890, #6907, #6935 (6890-14e96e0.md, 6907-0546433.md, 6935-7e5dc43.md), 23 Nov 2026
