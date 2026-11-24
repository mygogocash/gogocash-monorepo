# Prove lifecycle race guards with a revision-guard drop and an in-run command-read skip

- Lesson: Because the revision compare-and-set, the `request_key` unique index, and write conflicts keep lifecycle races green when only a fence drops, prove race guards using a revision-guard drop and an in-run command-read skip.
- Why: On #6882, dropping the fence alone (S01) failed only the epoch and attempt-count tests, whereas G1 (revision guard) and G2 (in-run command read) failed the races.
- Source: #6882 (6882-cbf50c7.md), 23 Nov 2026
