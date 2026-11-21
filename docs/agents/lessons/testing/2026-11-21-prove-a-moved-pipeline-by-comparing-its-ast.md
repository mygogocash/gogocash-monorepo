# Prove a moved pipeline by comparing its AST

- Lesson: Check a "moved whole" claim by AST: parse main's file and the new adapter with `@babel/parser`, print each aggregate argument with `@babel/generator` (comments off, raw literals stripped), compare the strings, and plant a key-order swap as a control. A name-and-indent compare of top-level declarations is only a spot check.
- Why: On #6862 a scratch compare of five nested pipelines returned 11 MATCH and three flagged controls. On #6851 a moved-line count (874 moved, 91 not) could not show a reordered stage or a changed option.
- Source: #6851 and #6862 (moved pipelines), 21 Nov 2026
