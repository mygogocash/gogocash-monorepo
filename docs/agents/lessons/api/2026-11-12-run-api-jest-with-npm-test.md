# Run the apps/api suite with `npm test`, never a bare `npx jest`

- Lesson: From `apps/api`, run `npm test` (it adds `--experimental-vm-modules`), or prefix `NODE_OPTIONS="--experimental-vm-modules"` for a single file. A bare `npx jest` only works for specs that import no Nest package.
- Why: Nest 12 ships as ES modules; without the flag 1,169 suites fail with "Must use import to load ES Module: @nestjs/common", which looks like a broken branch and hides the real failures.
- Source: #3095
