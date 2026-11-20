# Coverage paths are relative to the API's jest root, `src`

- Lesson: The API's jest `rootDir` is `src`, so `--collectCoverageFrom` takes `admin/lookup/admin-lookup.service.ts`, not `src/admin/...`. A pattern that matches nothing is not an error: the run passes and the table reports 0 for "All files". Check that the coverage table lists each file you asked for before reading any percentage.
- Why: The first Babel coverage run of the three #6402 Part 6 recorded specs printed `All files | 0 | 0 | 0 | 0`; with the `src/` prefix dropped it listed the six moved files and their uncovered branch arms.
- Source: #6402 Part 6
