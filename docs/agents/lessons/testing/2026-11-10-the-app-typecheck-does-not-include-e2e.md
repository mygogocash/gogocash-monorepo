# The app typecheck does not include e2e

- Lesson: `apps/app/tsconfig.json` does not include `e2e`, so `npm run typecheck -w @gogocash/mobile` proves nothing about those specs.
- Why: Knip also ignores `apps/app/e2e`.
- Source: #5990
