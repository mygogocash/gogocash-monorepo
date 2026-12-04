# Shuffle the calls, not the started promises

- Lesson: To start concurrent calls in a random order, shuffle functions that start them, then call each one (`starts.sort(...)`, then `starts.map((start) => start())`). An async call starts when it is called, so sorting the promises it already returned does not change the order in which the calls began.
- Why: The daily check-in claim specs (MongoDB and PostgreSQL) built an array of started `claim` promises in member order, then sorted it "so duplicates for one member interleave with other members". Every claim had already started in member order, so the sort never changed the order in which the claims started. oxlint's `no-floating-promises` flagged the sort, whose result is an array of promises that nothing awaits.
- Source: #7420 (Part 5b, area 2)
