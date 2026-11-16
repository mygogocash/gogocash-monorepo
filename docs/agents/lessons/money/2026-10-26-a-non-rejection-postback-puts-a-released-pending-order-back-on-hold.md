# A non-rejection postback puts a released pending order back on hold

- Lesson: Counting the receipt on the pull means any non-rejection postback puts a released pending order back on hold, and no operator path is left.
- Why: Skip non-rejection postbacks on a row that already has a hold release, and do not write. The pull alone moves a released row.
- Source: #4085
