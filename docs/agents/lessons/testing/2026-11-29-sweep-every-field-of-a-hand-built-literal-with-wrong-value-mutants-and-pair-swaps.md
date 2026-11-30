# Sweep every field of a hand-built literal with wrong-value mutants and pair swaps

- Lesson: When a move replaces "pass the whole document" with a hand-built object, sweep every field of the new literal with a replace-by-wrong-value mutant and add one pair swap per look-alike pair.
- Why: On #7153, all 19 fields of `chatAsThreadRow` died, but only 6 on the unit leg, and a swap of two flags survived everything (S06, S26).
- Source: #7153 (`notes/reviews/7153-ef20bf43-firstpass.md`)
