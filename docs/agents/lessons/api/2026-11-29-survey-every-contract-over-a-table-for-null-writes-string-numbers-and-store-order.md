# Survey every contract over a table for null writes, string-typed numbers, undeclared fields and store order

- Lesson: In a DDL-only slice, read every contract over the table, the writer ports too (admin banners, curated lists), for stored nulls beside missing fields, numbers stored as text, keys outside the schema that a contract reads back, `__v` and store order, not only the reader port the Plan names, and list each contract case per class in the PR body.
- Why: #7212 covered the first class in full, the second in part and the third not at all. #7225 read the CMS contract only, while the admin contracts store `image_1: null`, `__v`, `legacy_note`, `target` and `position: 'x'`, which its tables cannot hold.
- Source: #7212 (`notes/reviews/7212-4bd6cc1.md`); also #7225 (`notes/reviews/7225-51b2af6.md`)
