# A test file's own npm script does not put it in CI

- Lesson: Before you rely on a `scripts/*.test.mjs` file, find the command that CI runs for it: grep `.depot/workflows/` and `.githooks/` for the npm script that names the file. A root script such as `test:money-arithmetic-lint` runs only when someone types it, and nothing fails while no workflow calls it. Add the file to the suite of its area (`test:delivery-scripts` for gate scripts, which `ci.yml` runs on any `scripts/**` change) in the same PR.
- Why: `scripts/lint-money-arithmetic.test.mjs` pinned the money-arithmetic gate's matcher, but its only runner was `test:money-arithmetic-lint`, which no workflow or hook called. A change that broke the gate's matching would have passed CI. #7420 Part 2 found this while it moved the check on admin's money fixture from ESLint into that file.
- Source: #7420 Part 2
