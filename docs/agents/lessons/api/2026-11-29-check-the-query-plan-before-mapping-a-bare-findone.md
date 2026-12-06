# Check the query plan before mapping a bare findOne

- Lesson: Run the recorded filter with `explain()` on a throwaway MongoDB instance with the production indexes before choosing a PostgreSQL sort for an unsorted `findOne()`. Seed two matches whose index and insertion orders differ.
- Why: With `flash_sale_market_window`, `findEnabledOverlap` names the earliest start, then the earliest end, with insertion order breaking equal-window ties. A candidate window can overlap two enabled campaigns that the API accepted separately, and the 409 response names the first clash.
- Source: #7261
