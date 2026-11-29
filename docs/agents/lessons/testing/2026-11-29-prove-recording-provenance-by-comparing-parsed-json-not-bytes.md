# Prove a recording's provenance by re-recording and comparing the parsed JSON, not the bytes

- Lesson: Re-record into a fresh folder to prove provenance, and compare the parsed JSON, not the bytes.
- Why: An answer built from a `$group` result keeps the group's return order, so `job_counts` in six status recordings differs by key order on every re-record while the `toStrictEqual` replay passes (#7127).
- Source: #7127 (`notes/reviews/7127-16cd86d5-firstpass.md`)
