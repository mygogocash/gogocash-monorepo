# A mutant runner restores mocks and env after every mutant

- Lesson: After every mutant, including when apply or restore throws, run `vi.restoreAllMocks()` and `vi.unstubAllEnvs()` in a `finally`. A `vi.doMock` mutant still undoes its own mock.
- Why: A mutant that stubs env or spies and then throws leaves the next case on poisoned state, so survivors and false greens hide real breaks.
- Source: #6041 (Medium)
