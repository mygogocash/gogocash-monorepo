# Prove a persisted-state assertion by removing the count assertion from the sweep mutant run

- Lesson: To prove a persisted-state assertion in a sweep test, run the sweep mutant with that test's count assertion removed; otherwise the count fails first and the snapshot never runs.
- Why: On #6908, O3 and O7 died on the modified count; only with it removed did the active-absent snapshots (`:1287`, `:1370`) show that they catch the change.
- Source: #6908 (`notes/reviews/6908-39e7559.md`)
