# Prove format-only commits by comparing emitted JS or naming the differing token

- Lesson: Prove a "format only" commit changes no semantics via the emitted JS or by naming the exact token difference rather than assuming token-stream identity.
- Why: Prettier's line re-wrapping can add a trailing comma, altering the token stream even in a formatting-only commit.
- Source: #6982 (`notes/reviews/6982-c3ec5f3.md`)
