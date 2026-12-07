# A fixture builder that fills a field and its legacy alias hides a branch of the scope

- Lesson: When a contract's row builder sets both the primary field and its legacy alias (`user_id` and the `aff_sub1` tag), every row it builds matches both branches of the scope `$or`, so only a branch that some case deletes is pinned. Build default rows with the primary field only, add the alias in the cases that need it, and give each branch a row that matches through it alone (a `user_id`-only row, a `user_id` row with another member's tag, a tag-only row).
- Why: In #8027 `conversion(n)` set both fields, so a tracked read scoped by the tag alone (R01) passed the contract on the stand-in and on MongoDB and died only on call pins. With the builder on `user_id` only, R01 fails the positive tracked case by an answer on both legs.
- Source: #8027
