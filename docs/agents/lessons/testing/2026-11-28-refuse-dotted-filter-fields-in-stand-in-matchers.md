# Refuse dotted filter fields in in-memory stand-in matchers

- Lesson: Once a stand-in matcher treats `null` as matching a missing field, explicitly reject dotted field paths (such as `'scope.kind'`) in the stand-in matcher, just as unknown `$` operators are rejected.
- Why: Otherwise any dotted field is treated as missing on every flat row, causing a dotted `null` predicate (`'scope.kind': null` in `#7108` `D1`) to match every row on the stand-in while failing 3 tests on MongoDB.
- Source: #7108 (`notes/reviews/7108-50788e2.md`)
