# Cut a recorded log line before its first stack frame

- Lesson: When a spec records the Nest and console lines of a step, cut each line at its first `    at ` frame before it is kept. Read the first recording for `/Users/` (or any absolute path) before trusting the set.
- Why: The global exception filter logs `error.stack` on every HTTP error, so the first recording of a 404 step held the machine's absolute paths and line numbers of the service, the controller and `node_modules`. Such a recording fails on every other machine and after every edit above the throwing line, and it commits a local path.
- Source: #6465 Part 2 (`apps/api/src/involve/involve-mint.recorded.mongo.spec.ts`, `withoutStack`)
