# Confirm the preview database before a count

- Lesson: Do not guess the preview Mongo target from the service name. A mismatched --confirm-target prints the expected host and database before it connects.
- Why: On 14 Nov 2026 the preview API host still used an old private staging name and the database was test, while counting for #6315.
- Source: #6315
