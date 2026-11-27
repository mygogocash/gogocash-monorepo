# Return a hydrated-style document from fake non-lean queries so expectPlainRow catches dropped .lean()

- Lesson: In fake models, make `findById` and `findOne` return a thenable query whose non-lean resolution is a hydrated-style document rather than a bare `{ lean }` object.
- Why: A bare `{ lean }` wrapper turns every dropped-`.lean()` mutant into a wrapper failure instead of exercising `expectPlainRow` (#6916 M11, D2c, L2a-L2c).
- Source: #6916 (`notes/reviews/6916-dcec62d-r2.md`)
