# Put a decoy for a claim-unset field on a lease-lost step, not a completing job

- Lesson: Put a decoy value for a field that a claim unsets on a step where the job ends without a later write (such as a lease-lost step), not on a job that completes.
- Why: On #6968 round 2, adding `last_error_code` to step 40's seed pinned nothing because completion unset the field again and the after-row hid the difference; only step 53c killed M26 on rows.
- Source: #6968 (`notes/reviews/6968-de01f5f.md`)
