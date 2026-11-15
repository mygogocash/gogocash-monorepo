# Run Stryker through `npm run mutation:changed`, not `npx` or a bare `stryker run`

- Lesson: Start a mutation run on API code with `npm run mutation:changed` (add `--files <path>` for one file). Do not run `npx -p @stryker-mutator/core stryker run` or a bare `stryker run` from `apps/api`.
- Why: Stryker's tsconfig step imports `typescript`, which `@stryker-mutator/core` does not declare; under `npx` there is none next to it and the run stops with `ERR_MODULE_NOT_FOUND` in `TSConfigPreprocessor`. A bare run uses Jest's `--findRelatedTests` on the mutated file, so `common/legacy-cron-gate.ts` (63 importers) loaded hundreds of specs into one process and ran out of memory twice. The wrapper gives Jest only the file's own specs and puts the sandbox where the scanners still find the repo root.
- Source: #6454 (the Part 1 spike, 15 Nov 2026); knowledge/testing/mutation.md
