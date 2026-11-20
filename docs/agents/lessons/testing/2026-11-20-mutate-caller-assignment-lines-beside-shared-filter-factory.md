# Mutate caller assignment lines as well as a shared filter factory

- Lesson: A mutant that drops a key inside a shared filter factory affects only callers that spread it, because callers copying by assignment send `undefined` (which the driver writes as `null`); mutate each caller's own assignment line too.
- Why: On #6809, mutant B7 failed only the stats steps, while B7b and B7c on the list's two assignment lines failed list step 94.
- Source: #6809 (6809-d37e291-r2)
