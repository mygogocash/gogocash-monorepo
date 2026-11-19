# Assert a mongod version floor or read from test:mongo rather than pinning 8.2.6

- Lesson: Read the configured `mongod` version from the runner or assert a minimum version floor in specs instead of hard-coding a patch version.
- Why: `missing-orders.cli.mongo.spec.ts` asserts `8.2.6` while `test:mongo` pins `8.3.7`, failing 1 of 13 tests on `main` and every `test:mongo` run.
- Source: #6809 (6809-6855873)
