# Re-record in place without moving or deleting files under no-removal orders

- Lesson: Because the stock recorder writes with `flag: 'wx'` and never overwrites existing files, verify or re-record in place under no-move/no-delete orders using a temporary env-gated overwrite (`flag: 'w'`) or byte-comparison in `recorded-service-call.ts` (or `git restore` + `RECORD_RESPONSES=1` when resetting to base), then restore with `git checkout --` and verify SHA-256 hashes.
- Why: Moving recordings aside or deleting them violates no-removal orders, while running `RECORD_RESPONSES=1` unmodified against existing files only replays.
- Source: #6905 (`notes/reviews/6905-6f373b6.md`), #6906 (`notes/reviews/6906-9a6806a.md`), #7091 (`notes/reviews/7091-87ed9ee.md`)
