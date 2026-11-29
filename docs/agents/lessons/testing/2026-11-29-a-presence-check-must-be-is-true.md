# A presence CHECK must be wrapped so a NULL kind cannot pass

- Lesson: Write a presence or kind CHECK as `CHECK ((...) IS TRUE)`. A `CHECK` treats a NULL result as success, so `(kind IS NULL AND typed IS NULL AND raw IS NULL) OR (kind = 'value' AND ...)` stores a typed value with a NULL kind: both `kind = 'value'` comparisons are NULL and the OR is NULL. An insert helper that fills the kind hides that hole. Give the schema spec one NULL-kind row per path, plus a raw JSON null with a NULL kind, a `'null'` kind with a SQL NULL raw, and a `'value'` kind with a NULL column or a raw value.
- Why: #7219's ten presence CHECKs stored a typed value with no kind. Dropping the "missing" branch of all ten survived the whole schema spec, because that branch was never what let the all-NULL triple through.
- Source: #7219
