# Seed cap-minus-attempted valid rows plus one decoy per count predicate

- Lesson: To make a count-filter predicate fail by answer when dropped, seed `cap - attempted` valid rows (plus one single-valid-row equality case) alongside one decoy per predicate.
- Why: In #6902 step 46, seeding 2 valid rows against a cap of 2 meant dropping any predicate (I3–I6) still tripped the cap and died only on the command log.
- Source: #6902 (6902-eba595d.md), 23 Nov 2026
