# Replace the callee with a no-op or identity function when mutating trailing-comma calls

- Lesson: When a mutant drops a function or logger call whose arguments end in a trailing comma, replace the callee identifier with an inline no-op or identity function rather than `void (` or bare parentheses.
- Why: Bare parentheses around a trailing comma (`( x, )`) are a syntax error that broke mutant compilation on #6916 (`void (`) and #6921 (`asPlain`).
- Source: #6916 (`notes/reviews/6916-dcec62d.md`), #6921 (`notes/reviews/6921-4dc25ca.md`)
