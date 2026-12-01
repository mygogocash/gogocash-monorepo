# Keep a contract database name under 64 characters

- Lesson: Build a per-run contract database name from a short prefix and one `randomUUID()`, and keep the whole name at most 63 characters.
- Why: A long descriptive prefix plus a UUID made `createCollection()` fail in `beforeAll` with `db name must be at most 63 characters`, so every test failed for a setup reason instead of the intended RED.
- Source: #6403 Part 9b, PR B
