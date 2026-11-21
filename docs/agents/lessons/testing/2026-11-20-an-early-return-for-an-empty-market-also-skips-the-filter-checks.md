# An early return for an empty market also skips the filter checks, so it is not read-nothing

- Lesson: A list or summary that returns early for an admin with no markets also skips the 400 its filters would raise, so removing the early return is not an equivalent change. Give the empty-market caller a filter the service refuses (a status outside the list, a score bound too large to read) and record the empty 200: the step then changes when the early return goes.
- Why: In the answer-only mutant pass the early return of the subscriptions list, the credit-scores list and summary and the membership list and summary all survived, because every step that asked as a region with no country sent no filter and both versions answered the empty list. Each survivor died as soon as the same caller sent one refusable filter.
- Source: #6402 Part 20
