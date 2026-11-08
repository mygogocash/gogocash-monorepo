# An access level never changes from a native select in a table row

- Lesson: Show a role (or any setting that grants access) as words in its row, and change it only in a dialog that names the person, both values and what changes, with Save; after the write, a toast offers Undo through the same request. Pin it with a test that the table holds no `combobox` (Admin users: `roleControlsInTable`).
- Why: On Windows and Linux Chrome an arrow key on a focused, closed `<select>` changes its value and fires `change`, so one stray key while tabbing sent PATCH /admin/:id. A confirm for only the "risky" pairs still let Viewer to Admin through silently (UX review item 3, 7 Nov 2026).
- Source: #5705 (UX review item 3)
