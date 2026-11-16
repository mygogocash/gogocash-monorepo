# Find hand-built service specs in other folders when adding a constructor port

- Lesson: When a service gains a constructor dependency (a port), search all API specs for hand-wired instantiations using `git grep -n -E "^[[:space:]]+<ServiceName>,[[:space:]]*$" -- 'apps/api/src/**/*.spec.ts'` (`git grep -E` does not accept `\s`), and run the full API suite once.
- Why: Scoped module runs miss specs in other folders that build the real service by hand; on #6620, `src/auth/auth-sign-in-log.spec.ts` failed 27 tests in CI after every scoped run passed.
- Source: #6620
