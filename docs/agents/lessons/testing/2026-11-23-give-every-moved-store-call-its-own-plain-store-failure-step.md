# Give every moved store call its own plain store-failure step and swallow mutant

- Lesson: Give every moved store call—including intermediate helper calls such as hold, re-read, reclaim, mark-failed, and derived lookups—its own step where that call fails with a plain store error (`fail()`), and test a `.catch(() => null)` swallow mutant on it.
- Why: In #6866 (M8, M9) and #6894 (five error-swallowing mutants), write-conflict steps pinned swallows only for transient errors while plain store-error swallows passed all tests.
- Source: #6866, #6894 (6866-7b09f53.md, 6894-9240450.md), 23 Nov 2026
