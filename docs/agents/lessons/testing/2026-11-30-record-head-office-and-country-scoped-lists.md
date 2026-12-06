# Record head-office and country-scoped admin lists

- Lesson: Record scoped admin lists for both head office and country teams. Seed an out-of-market row that head office can see and a non-matching row for each optional filter.
- Why: The Thai approver recordings still passed when head-office product and order lists returned empty arrays. The new recordings also catch a dropped filter by showing which rows the request excludes.
- Source: #7303 (fix round 2, M1)
