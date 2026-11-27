# Read a migration board row's pr field before updating its stage

- Lesson: Verify the `pr` field on a migration board row before changing its stage, because each Part has separate rows (`pN` for the move PR and `pNrec` for its recorded suite).
- Why: Booking #6901 (`p9rec`) onto #6921's move row (`p9`) showed an unmerged money PR as done until corrected.
- Source: #6901, #6921 (`notes/lessons-inbox.md`)
