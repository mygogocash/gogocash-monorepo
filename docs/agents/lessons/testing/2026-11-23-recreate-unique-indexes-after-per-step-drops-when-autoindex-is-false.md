# Recreate unique indexes before dependent steps when autoIndex is false and steps drop collections

- Lesson: A recorded spec that connects with `autoIndex: false` and drops collections between steps must recreate unique indexes before any step whose behavior relies on them.
- Why: In #6905 step 04 ("held lease not taken"), the missing unique index allowed a second lease row and a full scan that production refuses.
- Source: #6905 (6905-9ed5ad0.md), 23 Nov 2026
