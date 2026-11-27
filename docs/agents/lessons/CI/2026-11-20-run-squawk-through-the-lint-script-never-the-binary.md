# Run Squawk through the lint script, never the squawk binary directly

- Lesson: In CI and in hooks, run `npm run lint:postgres-migrations` (or `node scripts/lint-postgres-migrations.mjs <files>`), never `squawk` with a computed file list.
- Why: Squawk 2.72.0 prints `[]` and exits 0 when it is given no path, ignores a misspelt key in its config without a word, reads any `.squawk.toml` above the working directory, and obeys an ignore comment that names no rule; the script refuses an empty folder, always passes its own `--config`, refuses those comments and `squawk-disable-assume-in-transaction`, and checks Squawk's report against its exit code.
- Source: #6408 (Part 4)
