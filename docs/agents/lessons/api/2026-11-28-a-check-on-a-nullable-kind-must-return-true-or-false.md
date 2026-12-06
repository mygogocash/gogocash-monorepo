# A CHECK on a nullable kind must return true or false

- Lesson: A PostgreSQL CHECK treats a null result as success. `kind = 'string' OR kind IS NULL AND value IS NULL` is null when `kind` is null and `value` is set, so the row is stored. Write the agreement as a CASE that starts with `WHEN kind IS NULL` and ends with `ELSE FALSE`, and pin the unknown spelling plus each value shape.
- Why: On #7217 the first OR form stored a source whose kind was absent. Whole-CHECK drops died in review while `ELSE TRUE` and loosened branches survived until each cell of the truth table had an answer.
- Source: #7217
