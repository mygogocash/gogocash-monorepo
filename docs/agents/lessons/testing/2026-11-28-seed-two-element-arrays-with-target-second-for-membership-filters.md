# Seed two-element arrays with the queried value second for array-membership filters

- Lesson: When a filter matches an array field by membership, seed at least one row whose array contains two values with the queried value in the second position.
- Why: On `#6906`, every `retired_password_uids` list held a single element, so a mutant checking only the first element (`A1`) changed only the command log on MongoDB.
- Source: #6906 (`notes/reviews/6906-af8e655-mythos.md`)
