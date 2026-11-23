# Document DO blocks and function bodies as gaps in SQL migration linters

- Lesson: A SQL migration linter does not inspect statements inside a `DO` block or a function body; document that blind spot in the linter's known gaps and decide explicitly whether migrations may contain `DO` blocks.
- Why: In #6845, `DO $$ BEGIN CREATE INDEX ... END $$;` passed Squawk cleanly with no timeout set while the same statement outside the block triggered 3 findings.
- Source: #6845 (6845-69ecc06-r4.md), 23 Nov 2026
