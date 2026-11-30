# Map stored numeric text by read mode

- Lesson: When migrating numeric text stored in a MongoDB number path, check whether each adapter hydrates the row or reads it lean.
- Why: A hydrated fee-rate reader returned 25 for stored numeric text. Treating text as nonnumeric across all readers would change that answer.
- Source: #7212
