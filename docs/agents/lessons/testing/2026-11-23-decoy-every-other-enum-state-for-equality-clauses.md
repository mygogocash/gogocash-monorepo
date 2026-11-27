# Seed a decoy for every other enum state on an equality clause

- Lesson: An equality clause on an enum needs a decoy row for every other state (such as `active`, `retired`, `purging`), not just one state for a dropped-clause mutant, or a widened `$ne` or `$in` survives.
- Why: In #6866 call 5 lifecycle, widened `$ne` and `$in` mutants (M4, M4b) survived without decoys covering every excluded enum state.
- Source: #6866 (6866-7b09f53.md), 23 Nov 2026
