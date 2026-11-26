# Use git grep -w for whole-word matches instead of \b

- Lesson: In this repo's `git grep`, `\b` inside `-E` matches nothing; pass `-w` for whole-word boundaries instead.
- Why: A repo-wide `git grep -E "CustomerEntitlementService\b"` on #6933 returned zero hits even though two comment sites existed.
- Source: #6933 (6933-d3e117a.md), 23 Nov 2026
