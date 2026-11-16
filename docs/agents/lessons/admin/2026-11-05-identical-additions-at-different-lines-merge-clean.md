# Identical additions at different lines merge clean and duplicate the symbol

- Lesson: After merging main, run typecheck on the merged tree even when `git merge-tree` is clean.
- Why: On 5 Nov 2026, #5547 and main's #5523 each added the same `finiteOrNull` to `adminModulesApi.ts` on different lines. Git kept both, and admin typecheck failed with TS2393 so 44 suite files would not load.
- Source: #5547
