# A lost-write step needs a stored value its competitor can miss

- Lesson: To record a compare-and-set that loses, load a member whose stored value is SET: the filter names it, and the competitor's change (here an `$unset`) misses it. A member loaded with the field missing is read as `null`, and a competitor that leaves the field missing still matches `null`, so the write wins and the step records a plain success under a name that promises a lost race.
- Why: `GET /user/rating` writes back with `credit_score: user.credit_score ?? null`. Step 945 first used a member with no stored score, recorded an update and an audit row, and only the commands showed that nothing was lost.
- Source: #6402 Part 20
