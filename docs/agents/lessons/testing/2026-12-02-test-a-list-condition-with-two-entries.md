# Test a list condition with two entries, and one case per entry

- Lesson: For a port write whose condition is a list (such as `absentFields`), add a case with at least two entries: with either entry alone the write is refused and the row is unchanged, and with every entry absent it lands.
- Why: #7387's contract listed zero or one field, where "every field absent" and "any field absent" answer alike, so an adapter that refused only when all listed fields were set passed both legs, while the service sends several backfill fields in one list.
- Source: #7387
