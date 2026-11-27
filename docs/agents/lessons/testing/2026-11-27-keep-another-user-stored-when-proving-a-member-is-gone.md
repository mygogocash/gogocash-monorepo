# Keep another user stored in steps that prove a member row is missing

- Lesson: In any recorded step proving a member row does not exist, seed a second unrelated user in the collection so an existence check that drops its `_id` filter fails.
- Why: With an empty users collection, `existsById` with an empty filter `{}` answers the same as the real filter (#6905 U1).
- Source: #6905 (`notes/reviews/6905-6f373b6.md`)
