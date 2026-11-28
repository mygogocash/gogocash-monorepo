# Jest --runTestsByPath drops any path its set-up would not run, without a warning

- Lesson: In `apps/api` (Jest 30.5.2), `jest --runTestsByPath` fails the run on a named path its set-up would run (under rootDir, matching testRegex, outside `node_modules`) only when that path is missing or a folder; every other path, such as a typo that misses the pattern, a plain folder, a spec under `node_modules` or another checkout's spec, is dropped without a warning while the summary line still lists it, so a runner that passes explicit paths must refuse those itself and check that every path it passed is in the JSON report.
- Why: When other specs pass, the run exits 0 without the spec that was asked for; the old comment on `pickSpecs` in `scripts/api-jest-specs.mjs` called every missing path a silent drop, which hid both the loud case and the silent ones.
- Source: #7143 (eight cases measured on 28 Nov 2026; the commands and results are in the PR body)
