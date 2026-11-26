# Hash a merge proof with patch-id --verbatim

- Lesson: Prove an identical diff with `git patch-id --verbatim`, or by comparing both diffs after the hunk numbers are stripped. `git patch-id --stable` strips every whitespace character, so an indentation-only YAML change (an `if:` moved from a step to a job) hashes the same.
- Why: #7008's delta re-check found the identical-diff proof blind to that indentation move. A synthetic step-level `if:` and a job-level `if:` share a `--stable` id and differ under `--verbatim`. #7008 and #7019 stayed identical under `--verbatim`.
- Source: #7008, #7019 (`notes/lessons-inbox.md`, `notes/reviews/7008-02597ef-delta.md`)
