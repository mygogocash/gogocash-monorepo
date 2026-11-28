# Pair strict-fake $gt mutants with next-double $gte twins and count failed suites

- Lesson: When a strict in-memory fake rejects `$gte`-to-`$gt` by throwing on `$gt` rather than by assertion, pair each mutant with a `$gte` of the next positive Float64 (flipping the lowest bit via `BigInt64Array`), and count Jest JSON suites with status `failed` and 0 failed tests as suite errors.
- Why: In #6856 fix round 1, 8 `$gt` mutants died on the fake only by refusal while their 8 next-double twins died by assertion, and M07's crashed suite had shown as "-" in the mutant table.
- Source: #6856 (coordinator inbox), 21 Nov 2026
