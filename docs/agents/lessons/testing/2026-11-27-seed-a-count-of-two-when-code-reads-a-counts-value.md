# Seed a real count of 2 when code reads a count's value and mutate each consumer separately

- Lesson: When production reads a numeric count (such as a replay generation), seed a step whose count reaches 2, and mutate each consumer of that count (cap, probe key, stored field, resolver refusal) on its own.
- Why: Fixtures where counts only reach 0 or 1 cannot distinguish `countDocuments` with `limit: 1` from an uncapped count or a generation capped at 1 (#6905 OWN7 and OWN9 passed every answer until generation 2 was seeded).
- Source: #6905 (`notes/reviews/6905-3ff6220.md`, `notes/reviews/6905-98d24e3.md`)
