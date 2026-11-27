# Seed another real enum value as well as a missing field for optional-field equality

- Lesson: For an equality filter on an optional field that takes multiple real values (`event_kind`), seed a decoy holding another real value in addition to a row lacking the field.
- Why: A missing-field row alone cannot distinguish `event_kind: X` from `{ $exists: true }`, which let #6905 OWN3 survive every answer.
- Source: #6905 (`notes/reviews/6905-6f373b6.md`)
