# Log differing recording sections before toStrictEqual to separate answer kills from command kills

- Lesson: To classify each mutant kill as answer-visible or command-text-only in one replay, patch the recorded-response harness in a scratch clone to log or throw `DIFFSECTIONS: <sections>` before the unchanged `toStrictEqual` assertion.
- Why: Logging differing sections (`response.status`, `body`, `rows`, `provider`, `commands`) classified 75 mutants in the #6894 review without altering what passes.
- Source: #6894 (6894-51d0ba0.md, 6894-9240450.md), 23 Nov 2026
