# Aim stand-in Date mutants at extended-JSON $date hydration rather than row clones

- Lesson: When an in-memory stand-in stores rows in extended JSON, target Date-handling mutants at the helper that converts `$date` back into a `Date`, not at the row-clone helper.
- Why: In `#6925`, `copy()` never saw a `Date` instance after `M3`, making clone mutant `O4` equivalent while hydration mutants `FK5` and `O5` died.
- Source: #6925 (`notes/reviews/6925-442acd6.md`)
