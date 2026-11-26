# Mutate the result of a moved helper call as well as its arguments

- Lesson: When a round moves a call into a new helper function, mutate the result of the moved call as well as its arguments.
- Why: On `#6979` (`A19`, `A20`), `.trimEnd()` on the page text passed every test while `.trimEnd()` on the JSON text failed, revealing that only one of the two final newlines was pinned.
- Source: #6979 (`notes/reviews/6979-e4124db.md`)
