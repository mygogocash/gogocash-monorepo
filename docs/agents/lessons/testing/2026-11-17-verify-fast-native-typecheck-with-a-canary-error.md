# Verify a fast native TypeScript 7.0.2 typecheck with a canary error

- Lesson: With native TypeScript 7.0.2, a full `apps/api` typecheck takes 3 to 5 seconds even with `--incremental false`; verify it by checking the fresh `tsbuildinfo` file list and no-errors flag, plus a targeted canary error (such as a deliberate TS error or dropped harness member expecting `TS2741`), not by wall-clock duration.
- Why: A 3-second whole-workspace check looks like a no-op, yet native `tsc` 7.0.2 over 7,976 files still caught `TS2307` and `TS2322` on `#6621` and `TS2741` on `#6647`.
- Source: #6621 round 2, #6647
