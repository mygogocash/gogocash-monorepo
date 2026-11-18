# A scratch script that spawns mongod must wait for the child's exit event before it removes the data folder

- Lesson: A scratch script that spawns mongod must wait for the child's exit event before it removes the data folder: `setTimeout(...).unref()` followed by `process.exit` leaves the folder behind.
- Why: The first fuzz runs left 15 `review-6783-fuzz-*` folders under $TMPDIR until I removed them by hand.
- Source: #6783 ([6783-5d68e69])
