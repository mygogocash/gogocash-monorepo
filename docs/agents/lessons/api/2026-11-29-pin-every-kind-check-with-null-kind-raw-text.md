# Pin every kind CHECK with raw text and a NULL kind

- Lesson: Close a stored-kind CHECK with `(...) IS TRUE` or a CASE with ELSE FALSE, and test raw text with a NULL kind on every column. Pin each branch by its SQLSTATE, constraint name, unchanged rows and accepted twin. Preserve text characters so each reader can reproduce its MongoDB adapter's casts.
- Why: PostgreSQL accepts a CHECK whose result is NULL. The thirteen fee-rate kind checks accepted raw text without its kind, so readers could lose that value. A hydrated fee reader casts stored numeric text, while lean readers either return the text or treat it as absent.
- Source: #7212 (fix round 3, N1–N4)
