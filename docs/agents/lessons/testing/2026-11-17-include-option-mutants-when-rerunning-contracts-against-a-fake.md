# Include option-level mutants when re-running contracts against a fake store

- Lesson: When re-running contract mutants against both a real database spec and an in-memory model fake, keep the first review's option-level mutants (`returnDocument`, `sort`, `upsert` on `findOneAndUpdate`) in the fake's mutant set; a fake that models `returnDocument` and throws on unmodeled options kills them.
- Why: On `#6665`, option mutants `X04` (`returnDocument: 'before'`) and `X01` (`sort` on an update) survived the fake contract and died only on real MongoDB because the fake ignored options.
- Source: #6665
