# Test each decoy seed against the exact query text of the step citing it

- Lesson: Verify every decoy seed against the exact query text of the step that cites it; for example, a prefix decoy for `203.0.113.` (with trailing dot) must hold `203.0.113.`, not `203.0.113`.
- Why: Seen in step 600 and row 10 of #6823.
- Source: #6823 (6823-02cfda8)
