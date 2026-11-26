# Prove a steps hash on main plus only the pull-request edits

- Lesson: To prove "with comments dropped, the steps hash to main's text" after main has moved, put back main's file with only the pull request's edits applied, and run the pin. Also run the unchanged main file, which must fail.
- Why: #7038 at `6220f0b` passed 2 of 2 pins on main's file plus the pull request's edits.
- Source: #7038 (`notes/reviews/7038-6220f0b-delta.md`)
