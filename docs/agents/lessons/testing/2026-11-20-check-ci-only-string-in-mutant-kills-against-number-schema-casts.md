# Check CI-only string-$in mutant kills against Number schema types before calling a gap

- Lesson: A mutant sending text values in a Number path's `$in` is equivalent on MongoDB (Mongoose casts the query to the schema type) while failing in a strict fake; check any CI-only kill against the schema type before reporting a MongoDB gap.
- Why: On #6822, mutant OWN5 (`offerIds.map(String)`) failed 8 fake-contract tests and 0 of 139 MongoDB tests while recorded wire commands still held numbers.
- Source: #6822 (6822-a23a4d6)
