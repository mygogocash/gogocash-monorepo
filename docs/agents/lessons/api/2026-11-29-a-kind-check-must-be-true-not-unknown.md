# A kind check must be true, not unknown

- Lesson: Wrap a kind-marker `CASE` check as `CHECK ((CASE ... END) IS TRUE)`. A branch that compares `jsonb_typeof(NULL)` is NULL, and a CHECK that is NULL passes, so a set kind with no raw value is stored. Pin each branch with a refused row: the SQLSTATE and the constraint name.
- Why: The three date-shape checks on `mission_orders` accepted kind `text` and kind `number` with a null raw value. `CASE` only stops a null kind. It does not stop a null comparison inside a branch.
- Source: #7216
