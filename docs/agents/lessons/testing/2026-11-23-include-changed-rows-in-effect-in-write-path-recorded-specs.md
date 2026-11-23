# Include changedRowsIn in write-path recorded specs in the same PR

- Lesson: Every recorded spec covering a write path needs a `changedRowsIn` row effect in the same PR; with command logs alone, upsert keys, upsert flags, and sweep directions die only by command text.
- Why: In #6907, 36 of 79 mutants (including S03, S05, S06, S06b, and S10) passed on answers alone without `changedRowsIn`.
- Source: #6907 (6907-0546433.md), 23 Nov 2026
