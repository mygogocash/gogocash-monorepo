# CI's npx tsc is the native TypeScript 7 compiler, not the root's 6.0.2

- Lesson: From the repo root, `npx tsc` runs `@typescript/native` 7.0.2. The root `typescript` dependency is `@typescript/typescript6@6.0.2`, and its only binary is `bin/tsc6`, so `node_modules/.bin/tsc` is the native package's. CI's `npx tsc -p apps/api/tsconfig.json --noEmit` (`.depot/workflows/ci.yml`) therefore uses the same 7.0.2 compiler as `npm run typecheck -w gogocash-api`. Print `npx tsc --version` beside a quoted typecheck, and delete `apps/api/tsconfig.tsbuildinfo` before it.
- Why: #6869's review named CI's root compiler 6.0.2, and `node node_modules/typescript/bin/tsc` fails with MODULE_NOT_FOUND, so a builder who tries to run "the 6.0.2 one" by path checks nothing.
- Source: #6402 Part 21b (checked on the head's tree, 21 Nov 2026)
