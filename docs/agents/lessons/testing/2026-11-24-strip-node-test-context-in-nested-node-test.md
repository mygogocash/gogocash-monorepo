# Strip NODE_TEST_CONTEXT when spawning a nested node --test

- Lesson: When a test spawns a nested `node --test` (`spawnSync(process.execPath, ['--test', ...])`), delete `NODE_TEST_CONTEXT` from the child environment and add a planted failing test file as a self-check.
- Why: A nested `node --test` inherits `NODE_TEST_CONTEXT=child-v8` from its parent runner on Node 20, 22 and 26, causing the child process to exit 0 even when tests fail.
- Source: #6969 (stage-1 M2, coordinator inbox)
