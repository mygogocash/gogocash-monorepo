# When a job reads a stop switch before each item

- Lesson: When a job reads a stop switch before each item, add a case that sets it before the FIRST item of each loop (during the job's own listing reads, or between two passes), not only between items 1 and 2.
- Why: In #6774, moving the read to after each row (expiry) or after each reject (closure sweep) survived every unit and replica-set spec.
- Source: #6774 ([6774-682b2e8])
