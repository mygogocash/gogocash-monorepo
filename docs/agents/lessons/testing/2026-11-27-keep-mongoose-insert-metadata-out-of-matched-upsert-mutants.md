# Mutate matched upsert paths without an update pipeline that strips Mongoose insert metadata

- Lesson: Write a "different on match" upsert mutant as the real update plus an extra write on the matched path only, never as an update-pipeline `$replaceRoot` rewrite.
- Why: A `$replaceRoot` pipeline on #6921 dropped Mongoose's `__v`, `createdAt`, and `updatedAt` on insert, breaking 29 unrelated recorded steps for the wrong reason.
- Source: #6921 (`notes/reviews/6921-4dc25ca.md`)
