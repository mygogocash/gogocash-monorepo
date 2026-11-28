# On a collection scan sorted by `_id`, store the rows out of `_id` order

- Lesson: On a collection-scan read sorted by `_id`, store the rows out of `_id` order and use a limit of 1. A filter with an `_id` range (`$gt`, `$lt`) makes the index return ascending rows, so a dropped `.sort({ _id: 1 })` survives every step that reaches the read through the range.
- Why: Mutants that drop the account and conversion page sorts survived 43 steps of #6403 Part 3 slice B and died only on the command log. The tick's `_id` range returns ascending rows from the index. Only the operator repair, whose filter has no `_id` range, is a collection scan. Steps that store the rows as 3, 1, 2 and repair one make the lowest `_id` the answer. A paged scan needs the same treatment one page further on: with exactly one full page, a mutant that re-reads page one on page two ends on the page cap with the same cursor.
- Source: #7201 (#6403 Part 3, slice B, fix round 1)
