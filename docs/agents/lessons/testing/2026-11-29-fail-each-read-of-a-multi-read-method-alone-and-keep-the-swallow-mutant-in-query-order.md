# Fail each read of a multi-read method alone, and keep a swallow mutant in the original query order

- Lesson: Pin each read of a multi-read port method failing alone (a broken store for one collection), and run the swallow mutant order-preserving: `[...].map((q, i) => Promise.resolve(q).catch(...))`. Start the mutant's queries in the original order, because `.then()` inside the array literal starts that query early.
- Why: On #7128 the broken port failed all reads at once and recorded store-down steps throw synchronously from `Model.find`, so any one ranking read swallowing its own async failure passed both stores and 15 recorded suites; the first swallow mutants failed 48 recorded steps on command order alone, which read as a kill.
- Source: #7128 (`notes/reviews/7128-97eb479.md`)
