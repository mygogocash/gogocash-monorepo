# Check a lint exception why against every this.<model> reference in the file

- Lesson: Verify every lint-exception `why` against `grep -n "this\.<model>"` across the whole file, not only the hand-offs listed in the brief.
- Why: The `FeeRate` lint exception in `#6798` omitted the cash-back lock hand-off at `conversion-ingest.service.ts:3872`.
- Source: #6798 (6798-06b7836)
