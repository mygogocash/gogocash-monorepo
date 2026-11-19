# Read passed count and coverage-final.json on targeted coverage and filter Babel fnMap by line

- Lesson: Check the passed test count and `coverage-final.json` rather than Jest exit code on targeted `--coverage --collectCoverageFrom` runs, and select Babel `fnMap` class methods by line range rather than function name.
- Why: Targeted coverage exits 1 against the global 70% statement threshold even when all tests pass, and Babel `fnMap` names class methods `(anonymous_N)`.
- Source: #6803 (6803-d029c76)
