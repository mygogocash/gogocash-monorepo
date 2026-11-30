# Update migration comments after a CHECK changes

- Lesson: Before a DDL fix merges, scan the migration header and inline comments for CHECKs the fix changed or removed.
- Why: The #7227 header still named two CHECKs after their definitions had been removed.
- Source: #7227
