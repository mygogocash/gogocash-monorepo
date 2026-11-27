# Compare stored rows in extended JSON or assert instance types in MongoDB contract harnesses

- Lesson: In a port contract's MongoDB harness, compare stored rows in extended JSON (`$oid`, `$date`) or assert `ObjectId`/`Date` instance types instead of normalizing rows to hex and ISO strings.
- Why: Normalizing rows before assertion on #6925 let hex-string `user_id` values on four Mixed id paths pass both contract stores (W4, W8, W9, W10).
- Source: #6925 (`notes/reviews/6925-7fb8898.md`)
