# A Mongo regex whitespace class is ASCII only

- Lesson: Mongo `$regex` `\s` is ASCII only, while JavaScript `\s` and `trim()` also match Unicode whitespace such as NBSP, BOM, U+2028, and U+3000.
- Why: Put the real characters in the class, or those values stay after a trim the migration thinks it applied.
- Source: #2229
