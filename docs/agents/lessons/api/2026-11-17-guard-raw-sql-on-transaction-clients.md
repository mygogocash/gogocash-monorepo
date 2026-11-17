# Guard raw SQL on transaction clients across template arrays, strings, and nesting

- Lesson: Guard raw SQL on a transaction client by inspecting `TemplateStringsArray` inputs as well as strings and `.text`, and back the guard with a `now()` comparison before `COMMIT`.
- Why: On `#6621` round 2, the initial guard on `postgresClientOf` still let `$executeRaw\`COMMIT\``, `"SELECT 1; COMMIT"`, a leading comment, and a nested `$transaction` client commit the outer transaction.
- Source: #6621 round 2
