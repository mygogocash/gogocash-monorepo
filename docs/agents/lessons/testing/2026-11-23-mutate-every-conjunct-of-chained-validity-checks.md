# Drop every conjunct of a chained validity check as its own mutant

- Lesson: Mutate every conjunct of a chained validity check individually (such as `Number.isSafeInteger` and `< 0`), not only the headline inequality.
- Why: In #6874, the builder table mutated only `presentedVersion !== currentVersion`, leaving `Number.isSafeInteger` and `< 0` uncovered in the service while the guard spec pinned them with `-1` and `1.5`.
- Source: #6874 (6874-d0a2ca1.md), 23 Nov 2026
