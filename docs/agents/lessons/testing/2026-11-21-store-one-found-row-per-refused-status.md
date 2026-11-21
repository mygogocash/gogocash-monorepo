# Store one found row per refused status

- Lesson: A port contract pins the clauses and options a read has. Where a read must answer rows of every status, store one found row per refused status, or rely knowingly on the Mongo-only call-shape spec for extra clauses.
- Why: On #6847, status clauses and read options added or dropped passed both contract runs and died only on the call-shape specs and the recorded command text.
- Source: #6847 (extra clauses), 21 Nov 2026
