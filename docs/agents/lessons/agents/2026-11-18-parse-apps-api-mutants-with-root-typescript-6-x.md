# Parse apps/api mutants with the root TypeScript (6.x)

- Lesson: Parse apps/api mutants with the root TypeScript (6.x); apps/api pins TypeScript 7, whose JS API has no createSourceFile.
- Why: The review's mutant runner crashed on ts.ScriptTarget until it loaded the root's copy.
- Source: #6690 ([6690-fd6bbfc])
