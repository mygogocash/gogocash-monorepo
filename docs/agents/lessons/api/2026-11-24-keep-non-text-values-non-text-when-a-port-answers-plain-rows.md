# Keep non-text field values non-text when a port answers plain rows

- Lesson: Before a port answers plain rows with ObjectIds converted to text, list every service guard checking `typeof x !== 'string'` on returned fields, keep non-text values non-text, and pin that shape with a contract case.
- Why: On #6964 (L2), a legacy category name stored as an ObjectId was refused on `main` (`typeof name !== 'string'`) but would pass once stringified on the head.
- Source: #6964 (`notes/reviews/6964-5c962a8.md`)
