# Grep the shortest shared token before an "only ones" claim

- Lesson: When a review says some recordings are the only ones with leaked internal state, grep the shortest shared token (`$__`), not the longest (`$__parent`), and run the same pattern on a revision where the files still exist.
- Why: On #6826 the round 1 result said four block recordings were the only ones; `grep -rlF '$__'` also finds 7 pdpa recordings, so the claim held for `$__parent` only.
- Source: #6826 (recordings re-check), 21 Nov 2026
