# A one-second tsc over only the changed files catches spec type errors before the heavy queue

- Lesson: Before a long wait for a `heavy1` slot, type-check just the files you wrote. Make a throwaway `apps/api/tsconfig.check.json` (never committed) that extends `./tsconfig.json` with `"include": []`, `"incremental": false`, `"noEmit": true` and a `files` list of the new and changed specs, then run `npx tsc -p tsconfig.check.json` in `apps/api`. With the native compiler it follows the imports and finishes in about a second. Jest compiles with swc and never type-checks a spec, so only `tsc` sees these errors.
- Why: On #6468 Part 2 it reported `capture-every-log.spec.ts(105,28): error TS2554: Expected 0-1 arguments, but got 2`. `new Error('outer', { cause })` needs the ES2022 error lib, and the API compiles for ES2021. The spec had passed under jest, and the full `npm run typecheck` sat behind a queue of other builders' quiet runs for more than half an hour.
- Source: #6468 Part 2
