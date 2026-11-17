# Pin exact error identity and exact message in error tests

- Lesson: Pin an expected error by identity (`rejects.toBe(error)`) and a fixed HTTP error by exact message (`toThrow(new ConflictException(message))`) instead of `toThrow('text')`, and run a suffix mutant plus a store-error-wrap mutant on every new error test.
- Why: `toThrow('text')` matches substrings, so on `#6663` round 2 mutants that appended an identity to the duplicate message (`X2b`, `X2c`) or wrapped the store error (`E12`) passed all 275 tests.
- Source: #6663 round 2
