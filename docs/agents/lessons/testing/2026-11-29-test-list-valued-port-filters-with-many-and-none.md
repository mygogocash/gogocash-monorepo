# Test list-valued port filters with many elements and none

- Lesson: When a list-valued port input builds an `$in`, cover a list of at least two elements and an empty list in the shared contract.
- Why: With only `'all'` and `['TH']` in the programme-rules report tests, an adapter could keep just the first country or read every offer for `[]` and pass both stores and every recording.
- Source: #7125
