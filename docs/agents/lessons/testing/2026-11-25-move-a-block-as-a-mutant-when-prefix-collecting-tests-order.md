# Move a whole block as a mutant before claiming block placement is pinned

- Lesson: Before claiming only fixed text is unpinned when a test collects lines by prefix and compares the collected list, move an entire block of rows to another section as a mutant.
- Why: Prefix-collected comparisons pin each row's text and order among its own kind, not where the rows sit — moving 42 `Wrappers` rows under the `Sites` table passed 75/75 on `#6979` (`B45`–`B47`).
- Source: #6979 (`notes/reviews/6979-e4124db.md`)
