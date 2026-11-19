# Check numRuntimeErrorTestSuites and pass --forceExit on direct Jest wiring-mutant runs

- Lesson: When running Jest directly from a mutant harness in `apps/api`, pass `NODE_OPTIONS="--experimental-vm-modules"`, assert `report.numRuntimeErrorTestSuites === 0 && report.numTotalTests > 0`, and add `--forceExit` when a wiring mutant fails `Test.createTestingModule().compile()` after `MongooseModule.forRoot` has opened a connection.
- Why: Without `--experimental-vm-modules` ESM imports fail with `numFailedTests: 0`, and a `beforeAll` DI failure after `MongooseModule.forRoot` opens a connection leaves the handle open unless `--forceExit` is set.
- Source: #6791 (6791-8f895f8). See also [parse-mutants-with-swc-and-check-runtime-error-assertions](./2026-11-17-parse-mutants-with-swc-and-check-runtime-error-assertions.md).
