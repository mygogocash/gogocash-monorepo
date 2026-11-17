# A new consumer under the minimatch override needs an audited entry

- Lesson: When a new package declares `minimatch` in the 7 to 11.0.0 range, the repo's `minimatch@>=7 <11.0.1` override gives it 11.0.3, and `lockfile > minimatch and glob > every consumer moved off its declared range was audited` in `scripts/dependency-hygiene.test.mjs` fails until the package has an entry in `MINIMATCH_GLOB_FORCED_AUDITED`. Read how its installed code calls minimatch (11 removed `makeRe()`, `Minimatch#set` as RegExps and the other names the test lists) and write that call down in the entry.
- Why: `ts-morph` 28.0.0 brought `@ts-morph/common` 0.29.0, which declares `minimatch ^10.0.1` and calls only `minimatch(path, pattern)`, so the audited entry was enough and no override changed.
- Source: #6767 (task 1, the codemod)
