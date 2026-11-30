# Judge a stand-in's $gt against MongoDB on raw rows and port inserts separately

- Lesson: Test a model stand-in's `$gt` comparison against MongoDB separately for raw rows (`insertMany` bypassing Mongoose) and for port inserts.
- Why: On #6891, MongoDB type-bracketing answered `null` for missing/string/number expiries just like a Date comparison on raw rows, while Mongoose's `create` rejected uncastable strings and cast valid ISO/epoch inputs differently from a schema-less stand-in.
- Source: #6891 (`notes/reviews/6891-da1c3c4.md`)
