# Keep throwing .then-mapped query builders out of Promise.allSettled arrays

- Lesson: Calling `.then(fn)` on a Mongoose query executes it immediately, so a port method mapping rows with `.then` dispatches while a caller's `Promise.allSettled` array is still being built rather than inside `allSettled`; keep any builder that can throw out of that array.
- Why: On #6819 (note N1), a `failNext` spy failing the query on execution could not distinguish eager `.then` dispatch from lazy query execution.
- Source: #6819 (6819-fb53cef-firstpass)
