# Pin each CHECK's edges with accepted and refused rows in a schema spec

- Lesson: In a DDL schema spec, insert one accepted row per value of each enum CHECK and both edges of each shape CHECK: a limit accepted and limit + 1 refused; for a 24-hex id CHECK, a padded value, a 23-hex, a 25-hex, an uppercase value and a 24-hex value inside a longer string; for a `<> ''` CHECK, a value of spaces only and a one-character value, not only `''`.
- Why: 13 CHECK-precision mutants (a dropped flow, anchors, bounds) survived the #7220 schema spec, and four loosened 24-hex CHECKs survived a #7221 spec that tried only 'not-an-id'. In #7224, unanchored and case-blind regexes and a narrowed status enum survived; in #7230, `btrim(username) <> ''` passed all 36 tests although the register route can send `'  '`. Only the schema-drift snapshot text caught them, and it is regenerated with every migration edit.
- Source: #7220 (`notes/reviews/7220-ee7cd07.md`); also #7221, #7224 and #7230
