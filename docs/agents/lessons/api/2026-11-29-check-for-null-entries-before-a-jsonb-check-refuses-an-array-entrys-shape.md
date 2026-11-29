# Check for null entries before a jsonb CHECK refuses an array entry's shape

- Lesson: Before a jsonb CHECK refuses an array entry's shape, grep every reader contract for null entries in that array; brand-pages keeps null `program_orders` and `main_links` entries on purpose (#6002 L1).
- Why: The #7214 shape CHECKs refused three brand-pages contract seeds with 23514.
- Source: #7214 (`notes/reviews/7214-8fc41c7.md`)
