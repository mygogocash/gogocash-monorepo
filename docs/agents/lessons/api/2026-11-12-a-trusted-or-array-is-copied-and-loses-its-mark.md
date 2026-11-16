# A trusted $or array is copied and loses its mark

- Lesson: With mongoose 9.11.4 sanitizeFilter, do not pass an array on a scalar path, and do not assume a trusted $or array keeps its mark after the query is copied.
- Why: An array on a scalar path is no longer turned into $in: it raises CastError, and a one-item ObjectId or Date array unwraps. A trusted $or array is copied while the query is built, the copy loses the mark, and the cast fails with Cast to string failed.
- Source: #6198
