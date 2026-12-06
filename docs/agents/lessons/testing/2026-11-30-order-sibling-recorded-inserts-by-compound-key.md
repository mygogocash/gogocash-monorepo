# Order sibling recorded inserts by their compound key

- Lesson: When `changedRowsIn` omits generated insert IDs, order sibling tally inserts by the counter's compound key.
- Why: MongoDB can return upserted fields in different orders across runs. With the JSON-text tie-break, two tally rows swapped places and all six replays failed at case 01 or 03.
- Source: #7288 (`notes/reviews/7288-3d7e83a.md`, L1)
