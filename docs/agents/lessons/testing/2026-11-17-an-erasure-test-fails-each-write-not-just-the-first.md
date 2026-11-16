# An erasure test fails each write, not just the first

- Lesson: For a multi-write erasure, make each write fail in its own test. A swallowed error on a later write would leave member data undeleted, and nothing would show it.
- Why: In #6663, mutants that swallowed writes 2 to 5 passed every test.
- Source: #6663
