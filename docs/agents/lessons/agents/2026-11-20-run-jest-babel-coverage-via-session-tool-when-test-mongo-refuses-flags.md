# Run Babel coverage via a session-tool copy when npm run test:mongo refuses --coverage

- Lesson: Because `npm run test:mongo` refuses Jest flags such as `--coverage`, run Jest through a copy of the mutant session tool supporting extra arguments (such as `SESSION_JEST_EXTRA`), write `--coverageDirectory` to the scratchpad, and keep `--collectCoverageFrom` relative to `src` (`apps/api`'s `rootDir`).
- Why: On #6821, the first coverage run printed an empty `All files 0` table and the second was rejected by `test:mongo`.
- Source: #6821 (6821-a621f2e)
