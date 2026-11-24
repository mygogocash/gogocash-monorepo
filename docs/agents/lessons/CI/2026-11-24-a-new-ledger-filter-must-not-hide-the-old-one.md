# A new ledger filter must not hide the old one

- Lesson: When a tally adds a second filter, each negative test must pass the new filter and fail only the old one.
- Why: If every negative case also fails the new filter, removing the old clause still passes and the login or type check is no longer pinned.
- Source: #6969
