# Prove a ported MongoDB CLI's imports resolve by running with empty MONGO_URI

- Lesson: After moving a module behind a port, prove any MongoDB CLI script that imports it still resolves its `src/`-aliased imports by running its npm script with `MONGO_URI=` (set, empty).
- Why: Because `dotenv` preserves an already-set environment variable, the CLI loads every import and stops cleanly at `MONGO_URI is required.` without connecting; no spec imports the CLI, so broken `src/`-alias imports would otherwise go unseen.
- Source: #6960 (`notes/reviews/6960-783e972.md`)
