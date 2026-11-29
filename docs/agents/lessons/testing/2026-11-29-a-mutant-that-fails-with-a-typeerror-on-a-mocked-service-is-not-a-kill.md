# A mutant that fails with a TypeError on a mocked service is not a kill

- Lesson: A mutant that reads a property off a service the unit spec mocks fails with a TypeError, not an assertion: do not count those as kills.
- Why: On #7185, M25's only 5 failures were `Cannot read properties of undefined (reading 'run')`.
- Source: #7185 (`notes/reviews/7185-4f03ce7.md`)
