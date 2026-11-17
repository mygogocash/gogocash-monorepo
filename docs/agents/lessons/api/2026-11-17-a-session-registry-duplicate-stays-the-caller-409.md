# A session registry duplicate stays the caller's 409

- Lesson: The policy media registry's caller-session register answers today's 409 when the url hash is taken. The token method throws `DuplicateKeyError` through `duplicateIn`. A session method that today rethrows a store error unwraps `DuplicateKeyError` by `cause` identity.
- Why: `DuplicateKeyError` carries no store code. Letting it leave a session caller turns a 409 into a 500, the same break the fence bridge hit.
- Source: #6462 Part 3
