# Wrap a module mock with a bare `jest.fn()` when the test sets its answer

- Lesson: when a spec replaces a function of a module (here `bcrypt.hash`) and sets its result before every use (`mockResolvedValue`), build the mock as `jest.fn()`. `jest.fn(real.hash)` hands an overloaded callback-style function to a parameter the type-aware lint reads as a void callback, so `typescript/no-misused-promises` fails `CI / api · lint` on main, which the branch's own older lint config does not run.
- Why: #6405 Part Q1b, PR A (#7528). The recorded Mongo spec passed on the branch but CodeRabbit's check run on the merge ref failed at the mock line; the oxlint config on the branch predated the type-aware rules (#7420). Before pushing a new spec, take main's `apps/api/.oxlintrc.json` into account, or run the spec through `lint:ci` on a tree merged with main.
- Source: #6405 Part Q1b, PR A, fix round 1
