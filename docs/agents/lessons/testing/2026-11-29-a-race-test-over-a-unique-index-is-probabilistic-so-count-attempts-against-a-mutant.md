# A race test over a unique index is probabilistic, so count attempts against a mutant

- Lesson: A race test over a unique index is probabilistic: count attempts against a mutant before trusting the guard.
- Why: On #7136 E01, removing the thread key's unique index died in 5 of 7 runs at 20 attempts and in 2 of 2 at 300.
- Source: #7136 (`notes/reviews/7136-ffddfa18-firstpass.md`)
