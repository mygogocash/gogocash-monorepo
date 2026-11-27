# Pass `node --test` the test files, not a folder, in a CI step

- Lesson: In a CI step, give `node --test` the test files (a shell glob such as `dir/*.test.mjs`, as the knowledge job does), never a folder. Node 26.5.1, the version CI pins, and Node 22.23.4 load a folder argument as a module and fail with `MODULE_NOT_FOUND` without running a test, while Node 26.13.0 and 20.20.2 expand it. Read the job's own log to confirm that the expected number of tests ran.
- Why: The Plan and the preview-check skill's docs give `node --test .claude/skills/gogocash-preview-check/scripts/`, which ran 152 tests on a Mac with Node 26.13.0. The same step on the Depot runner printed `Cannot find module '.../scripts'`, `ℹ tests 1` and `ℹ fail 1`: no preview-check test ran, so a deliberately failing test never executed and the red gate proved nothing.
- Source: #7016 (first CI run, on `e975ba370`)
