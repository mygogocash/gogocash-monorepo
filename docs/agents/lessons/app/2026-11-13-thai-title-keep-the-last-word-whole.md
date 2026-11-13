# A short Thai title must keep its last phrase on one line

- Lesson: Thai has no spaces, so a phone can break a short title inside a phrase ("การติดตามของ Shopee ไม่" / "ทำงาน"). Put a word joiner (U+2060, `⁠`) between the parts that must stay together, in the catalogue string itself, and check the title at iPhone width in Thai before calling it done.
- Why: A title that splits a negation from its verb reads as a different sentence on the first line.
- Source: #3115 (missing-order claim flow: failed-link screen, owner wording 13 Nov 2026)
