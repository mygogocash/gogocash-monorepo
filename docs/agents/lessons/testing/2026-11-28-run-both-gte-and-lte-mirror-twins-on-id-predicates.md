# Run both $gte and $lte mirror twins on id predicates before calling them pinned

- Lesson: When a relational swap (`$gte` or `$lte`) on an id predicate dies only through a separate test, run its mirror twin too before marking the predicate pinned.
- Why: On `#6926`, `MW2` (`$gte`) on `modifyOne` died only through the compare-and-set's other-member miss, while its `$lte` mirror twin on compare-and-set survived both legs.
- Source: #6926 (`notes/reviews/6926-3b052c4.md`)
