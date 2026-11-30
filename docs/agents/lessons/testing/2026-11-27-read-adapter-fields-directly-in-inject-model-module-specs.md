# Read the adapter's own model fields in DI module specs instead of reading tokens back from the module

- Lesson: In a module spec guarding `@InjectModel` wiring, assert against the adapter instance's own fields (`adapter.termsAcceptanceModel`) rather than reading registered tokens back from the testing module.
- Why: Reading tokens back from the testing module on #6925 passed even when two `@InjectModel` tokens on the adapter were crossed.
- Source: #6925 (`notes/reviews/6925-7fb8898.md`)
