# When a value can come from two places, make the two differ

- Lesson: When code could take a value from either of two sources (the stored account's terms evidence or the caller's, a stored row or the payload), a step in which both hold the same value pins neither. On every path that reads it, seed the stored value missing or different beside a valid caller value.
- Why: On #6918 the account found again carried the same evidence as the caller in every journal-path and compensating step, so judging it on the caller's evidence passed all of them. Three steps with a stored account that has no evidence now answer 400 on those paths, as step 22 did on the legacy path alone.
- Source: #6918
