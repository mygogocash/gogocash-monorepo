# Cross-check regex import scanners against ts.createSourceFile over every file

- Lesson: Cross-check any regex import scanner against `ts.createSourceFile` across every source file (skipping `importClause.isTypeOnly` and `isTypeOnly` exports) before relying on it; `typescript` can be loaded read-only from a tree snapshot's `node_modules` if the worktree lacks one.
- Why: In #6871, checking 4,353 files with `ts.createSourceFile` settled with 0 misses that the import edges were sound so review effort could target non-import edges.
- Source: #6871 (6871-5c655ef.md), 23 Nov 2026
