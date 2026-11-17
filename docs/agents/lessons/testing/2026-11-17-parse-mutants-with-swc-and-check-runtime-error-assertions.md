# Parse mutants with @swc/core and read assertions when numRuntimeErrorTestSuites is set

- Lesson: Parse-check TypeScript mutants with `@swc/core`'s `parseSync(src, { syntax: "typescript", decorators: true })` instead of `require("typescript").transpileModule`, and inspect the per-test assertion results before calling a mutant invalid when `numRuntimeErrorTestSuites` is 1.
- Why: This repository's `node_modules` ships TypeScript 7.0.2 (the native port), which has no `transpileModule`, so calling it fails immediately while Jest already parses with `@swc/core`. In `#6408` N1b (`#6725`), an unhandled `pg` error event also set `numRuntimeErrorTestSuites` to 1 even though every test in the suite still ran.
- Source: #6725 (#6408 N1b)
