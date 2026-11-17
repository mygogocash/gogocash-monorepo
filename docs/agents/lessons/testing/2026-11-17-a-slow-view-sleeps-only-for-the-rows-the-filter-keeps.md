# A slow view sleeps only for the rows the read's filter keeps

- Lesson: A time-bound test over `createSlowView` needs slow rows that the read's own filter selects. The server drops a row a query refuses before the view's sleep runs, so a filtered count over rows it rejects ends at once and never reaches its `maxTimeMS`. Store on the slow rows every field each filter under test needs, and write that coupling in the harness comment and in the contract's harness interface.
- Why: #6463 Part 9's count time-bound test finished in 0.9 s and the counts resolved, because the slow rows matched neither category filter. With `categories` and `policy_category_id` stored on the seven slow rows, both counts stopped at the five-second bound.
- Source: #6463 Part 9
