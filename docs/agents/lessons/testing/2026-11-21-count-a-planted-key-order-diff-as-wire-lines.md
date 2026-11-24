# Count a planted key-order diff as wire lines only

- Lesson: To prove a planted key-order change fails only through the wire text, read one failing diff and count its changed lines: two per changed command text, and none anywhere else.
- Why: On #6859, OWN-wire-a (page write filter `{ target, market }` to `{ market, target }`) fails P312 with 4 changed lines, all wire texts.
- Source: #6859 (wire-text diff), 21 Nov 2026
