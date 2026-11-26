# Record money flows on existing state and measure branch arms inside conditional expressions

- Lesson: Money recordings need steps starting from existing state (retryable ingestion row, existing ledger key, second transition, reversal) rather than only first awards on an empty store, and branch arms must be measured because calls inside covered expressions can still stay unexecuted.
- Why: In #6901, 14 of 41 calls never executed (line 1794 hid inside a covered statement) and 18 money probes survived with all 21 steps byte-identical.
- Source: #6901 (6901-d421f7d.md), 23 Nov 2026
