# Grep existing lessons on origin/main before accepting a new lesson file

- Lesson: Before accepting a new lesson file, run `git grep -l -i -E '<key phrase>' origin/main -- docs/agents/lessons` on its key terms.
- Why: On #6891, two of four new lessons repeated existing lessons on `main` dated 2026-11-20 and CI 2026-11-17.
- Source: #6891 (`notes/reviews/6891-da1c3c4.md`)
