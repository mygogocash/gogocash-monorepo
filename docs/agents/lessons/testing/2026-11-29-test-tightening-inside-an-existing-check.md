# Test tightening inside an existing CHECK

- Lesson: If the schema spec pins constraint names, put tightening mutants inside an existing CHECK when testing whether accepted-row examples cover a restriction.
- Why: In #7231, the name assertion catches new constraints by itself. Two tightenings inside known constraints survived even though existing readers store the excluded values.
- Source: #7231
