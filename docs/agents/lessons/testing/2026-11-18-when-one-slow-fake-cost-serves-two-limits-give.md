# When one slow fake cost serves two limits

- Lesson: When one slow fake cost serves two limits, give each read its own cost (about 2.5 s for the 2 s read, 5.5 s for the 5 s read): the fake only proves "a limit below the cost", so raising SLOW_ROWS from 50 to 120 let the 2 s market bound drift to 5.9 s with CI green (mutant killed on the base, survives on the head).
- Why: #6660 shared one 6 s cost between the market and the GoGoPass tests.
- Source: #6660 ([6660-5b2f424])
