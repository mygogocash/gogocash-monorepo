# Test each named gate-conjunct claim with a mutant across the whole test folder

- Lesson: Treat every gate-conjunct line that names a step as a claim to test: drop each conjunct as a mutant and run the whole test folder, checking that each step actually fails on a reachable path.
- Why: In #7009's review (`7009-eab311a.md`), three citations were wrong (including one conjunct that could never be false on real MongoDB) and two conjunct drops passed all 924 tests in the folder.
- Source: #7009 (`notes/reviews/7009-eab311a.md`, `notes/lessons-inbox.md`)
