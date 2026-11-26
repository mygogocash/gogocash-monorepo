# Merge sharded jest coverage by the files each shard loaded

- Lesson: To join jest `--shard` coverage, take each file's map only from the shards whose tests loaded it (a reporter's `onTestResult` sees `testResult.coverage` before jest frees it), and the zero-hit map only for files no shard loaded. Never merge whole `coverage-final.json` files, and pass a custom jest reporter by absolute path: jest resolves it from `rootDir` (`apps/api/src`), not from the folder npm runs in.
- Why: With babel coverage and `@swc/jest`, jest builds a never-loaded file's zero-hit map from ES module output and a loaded file's map from CommonJS output, so they do not line up. On apps/api a whole-file merge counted 308 extra statements and 53 extra functions and lost 12 covered functions; the per-file merge matched the unsharded run to the count (138,953 / 163,272 statements).
- Source: #6994 (`scripts/ci/api-test-shards.mjs`)
