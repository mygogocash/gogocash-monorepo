# A paired timing baseline runs the binary the timed command finds on PATH, and is proved with a slow shim

- Lesson: When a timing test subtracts a bare start-up from a command that names a program by PATH (`node ...` in a hook), resolve that program the same way (`/bin/sh -c 'command -v node'` with the same environment) instead of using `process.execPath`. Prove it by putting a shim that sleeps then execs the real binary first on PATH: the old baseline fails, the new one passes. Prove the limit with a busy-wait mutant just over it.
- Why: A version manager's shim (or a different `node` first on PATH) makes the timed command pay a cost the baseline does not, so the test fails on a fast guard. In #6503 a 0.35 s shim made the old test report 361.6 ms of own cost; the new baseline passed, and a +250 ms mutant still failed the 200 ms limit (253.1 ms).
- Source: #6503 (`scripts/agent-hooks/settings.test.mjs`)
