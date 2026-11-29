# Remove all copies of a repeated guard before calling a pair shadowed

- Lesson: When a guard is repeated in three places (a find filter, an in-code check, an update filter), run the mutant that removes all three before calling the pair shadowed: only the triple moves an answer, and it shows the refusal step is not vacuous.
- Why: The `_id` and `fence_key` guards of the revision fence in slice A, steps 03 and 04.
- Source: #7201 (`notes/reviews/6403-p3-recordings-local-fix1-e1914d1.md`)
