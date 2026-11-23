# A missing cost is the attempt cap

- Lesson: When no cost is readable, because the review threw before any result or the result holds no number, bill the attempt cap. A readable cost stays usdToCents, also when the stream throws after the result.
- Why: Posting cost_usd 0 after a spent call under-counts the day. The test a thrown review and a missing result count the opus cap fails if the catch bills 0.
- Source: #6969
