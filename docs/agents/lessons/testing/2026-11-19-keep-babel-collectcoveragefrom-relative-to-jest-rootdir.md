# Write Babel collectCoverageFrom patterns relative to Jest rootDir (src)

- Lesson: Pass `collectCoverageFrom` globs relative to Jest `rootDir` (`src`), such as `admin/dashboard/*.ts` without a leading `src/`, when running Babel coverage through a session tool.
- Why: Prefixing `src/` passed all 231 tests in `#6802` while producing an empty `{}` `coverage-final.json`.
- Source: #6802 (6802-e834c88)
