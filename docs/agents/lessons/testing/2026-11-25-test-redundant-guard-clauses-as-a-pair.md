# Test redundant guard clauses as a pair before calling a survivor a gap

- Lesson: When two guard clauses check the same condition (such as the two `..` checks in `callSiteSourcePath`), mutate both together — or prove their redundancy — before calling a single-clause survivor a gap.
- Why: Either redundant clause catches the invalid input while the other is removed, making each single-clause mutant equivalent on its own.
- Source: #6982 (`notes/reviews/6982-c3ec5f3-firstpass.md`)
