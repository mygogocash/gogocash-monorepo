# Redact a value whole, then cut it to a length

- Lesson: When text goes into a report, a log or any field with a length limit, run the redaction (`redactForReport`) on the whole value first and cut the redacted text after, at a word. If the input itself must be bounded, mark the cut and drop the text just before it once the redaction brings it into reach (`keptMessage` in `apps/admin/src/lib/diagnostics/problemLog.ts`).
- Why: A value cut first matches no pattern: an email cut at character 200 loses its domain, a phone keeps 8 of 10 digits and an ObjectId 15 of 24, and each part reached the copy. Cutting a marked value before splitting its words left its last words in the report too (#5790 review round 1, M1).
- Source: #5710 (E3, review round 1 M1 on #5790)
