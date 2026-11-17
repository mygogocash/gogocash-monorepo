# A silent catch hides a private helper a move deleted

- Lesson: Before a move deletes a private method from a service, grep `this.<method>` across the whole file and move or reroute every caller. Jest compiles with swc and does not type-check, so a caller inside a `try`/`catch` that logs and returns `null` turns the missing method into a quiet wrong answer. Run the typecheck and the service's whole spec, not only the moved methods' tests, after a deletion.
- Why: #6463 Part 9 moved `activeCategoryFilter` into the category read port's adapter. `followedTermsCategoryId`, a Part 10 method that still reads the category model, called it inside a `try` that warns and returns `null`. `findOne` then lost `policy_category_id` and two unit specs failed on a missing field, not on an error. The filter now lives in `offer-category-filters.ts`, and the adapter and that method both import it.
- Source: #6463 Part 9
