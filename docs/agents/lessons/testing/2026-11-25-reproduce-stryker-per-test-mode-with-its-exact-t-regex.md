# Reproduce Stryker per-test mode with its exact escaped unanchored -t pattern

- Lesson: Reproduce Stryker's per-test mode by passing Stryker's own `-t` pattern (`(escaped full name)` joined with `|`, unanchored, case-insensitive) rather than a hand-typed test title.
- Why: Hand-typed titles can match different tests or miss quirks of Stryker's generated unanchored regex.
- Source: #7003 (`notes/reviews/7003-2e3bb07.md`)
