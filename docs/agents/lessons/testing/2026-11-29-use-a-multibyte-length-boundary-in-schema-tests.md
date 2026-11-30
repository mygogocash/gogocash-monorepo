# Use a multibyte length boundary in schema tests

- Lesson: Use an accepted multibyte value at a character limit alongside the ASCII boundary cases.
- Why: In #7263 and #7264, ASCII-only cases let `octet_length` replace `char_length` without failing the schema spec.
- Source: #7263, #7264
