# Retain value types that appear in cast errors

- Lesson: When a reader compares Mongoose CastError details, preserve the original type of the stored value through the migration.
- Why: The #7216 populate fuzz distinguishes a cast error for a stored number from one for stored text.
- Source: #7216
