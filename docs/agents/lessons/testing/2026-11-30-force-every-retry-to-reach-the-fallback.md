# Force every retry to reach the fallback

- Lesson: Seed a competing row through a separate client between the store's read and insert. Let MongoDB reject the insert, then remove the winning row before the next attempt. Leave the final winner in place and record the fallback read and answer.
- Why: Ordinary contention can exercise a retry without exhausting the retry budget. A separate client keeps the competing writes out of the command recording while MongoDB supplies each duplicate-key refusal.
- Source: #7293 (M2)
