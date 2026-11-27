# Prove a surviving mutant is non-equivalent with a scratch probe step before filing

- Lesson: Before filing a surviving mutant as a finding, prove it is not equivalent using a probe step in a scratch copy of the spec (showing production pays nothing while the mutant pays) and check ledger invariants.
- Why: On #6901, probes proved O5 and O6 paid 50 and 80 points while O2 was equivalent because `assertSamePointLedgerEffect` already guarded the shared bonus key.
- Source: #6901 (`notes/reviews/6901-a7efc4e.md`)
