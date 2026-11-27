# Seed decoys sorting below and above on unmatched groups for join equality tests

- Lesson: For a join or match predicate tested by equality, store one decoy sorting below the kept value and one sorting above it on a group with no match of its own, so both `$gte` and `$lte` widenings fail regardless of store return order.
- Why: In the #6862 review, widening the clicks join partner test to `$gte` (MY-J1) passed both stores because the only decoy, `'accesstrade'`, sorted below `'involve'`.
- Source: #6862 (6862-502d844.md), 23 Nov 2026
