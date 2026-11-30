# Pin Date types on port answers in the contract without adding string-to-Date helpers in services

- Lesson: When a port returns plain rows, pin `Date` instance types in the contract with a row containing a `Date` field and avoid adding defensive string-to-Date helpers in the service.
- Why: On #6925, an `asDate` helper in the service masked that the fake stand-in returned ISO strings instead of `Date` instances, letting mutant T2 pass every suite.
- Source: #6925 (`notes/reviews/6925-7fb8898.md`)
