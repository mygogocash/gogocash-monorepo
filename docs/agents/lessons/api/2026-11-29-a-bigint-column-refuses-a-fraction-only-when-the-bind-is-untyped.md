# A bigint column refuses a fraction only when the bind is untyped

- Lesson: A bigint column refuses a fraction only when node-pg binds it untyped (22P02); a numeric literal or `$1::numeric` rounds 501.5 to 502, so test the bind the adapter will use.
- Why: #7217's body claimed 22P02 for every non-integer.
- Source: #7217 (`notes/reviews/7217-d9ef598.md`)
