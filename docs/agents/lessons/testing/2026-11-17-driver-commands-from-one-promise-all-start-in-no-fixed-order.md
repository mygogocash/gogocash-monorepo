# Driver commands from one Promise.all start in no fixed order

- Lesson: When a recorded spec logs driver commands and a step's service sends them inside `Promise.all` (the category summary counts every listed category at once), list that group sorted, after the step's sequential commands, in a wrapper around the command-log effect. Replay a new recording at least three times in each time zone before trusting it, because a race can pass once.
- Why: #6463 Part 9's first recording of the category summary replayed green on the next run and then failed on the one after: the ten `countDocuments` aggregates start in a different order each time. Sorting the aggregates in a wrapper effect fixed it, and nine replays passed. The shared harness stays untouched.
- Source: #6463 Part 9
