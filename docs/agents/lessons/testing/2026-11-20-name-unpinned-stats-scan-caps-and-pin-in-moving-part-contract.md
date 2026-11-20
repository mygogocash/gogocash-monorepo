# Name unpinned stats-scan caps in the PR and pin them in the moving Part's contract

- Lesson: When a cap on a stats scan has no cheap `limit + 1` recording (such as `PARTNER_PAID_SCAN_CAP = 200`), name it as left unpinned in the PR and pin it in the port contract of the Part that moves the read.
- Why: On #6809, mutants B24a and B24b survived when the command log was turned off.
- Source: #6809 (6809-d37e291-r2)
