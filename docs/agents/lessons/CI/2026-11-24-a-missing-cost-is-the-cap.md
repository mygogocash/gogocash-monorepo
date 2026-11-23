# A missing cost is the attempt cap

- Lesson: When total_cost_usd is missing or the query throws, bill the attempt cap. A readable cost stays usdToCents. A recorded suite failure stays cost 0.
- Why: Posting cost_usd 0 after a spent call under-counts the day. The test a thrown review and a missing result count the opus cap fails if the catch bills 0.
- Source: #6969
