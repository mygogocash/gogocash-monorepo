# Check three kinds of note overclaim before filing

- Lesson: Before filing a note, grep the body's "Seen, not changed" for every universal claim, do not name an owner for a change unless a ledger entry says so, and check a sequence claim against the edit timestamps. `bin/authority-lint` does not catch an owner attribution that has none of its stale phrases.
- Why: #7040's first merge note had all three: a universal the body's own "Seen, not changed" contradicted, an owner line for `scripts/risk-tier.*` with no ledger entry, and a "fix round 1 filled the cost sections" line the edit history contradicted.
- Source: #7040 (`notes/lessons-inbox.md`)
