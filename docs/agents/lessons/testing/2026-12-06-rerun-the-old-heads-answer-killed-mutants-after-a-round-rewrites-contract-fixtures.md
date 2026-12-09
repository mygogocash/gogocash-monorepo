# Re-run the old head's answer-killed mutants after a round rewrites contract fixtures

- Lesson: When a fix round rewrites a port contract's fixtures (new expected values, a new default row), re-run the mutants the previous head killed by an answer against the rewritten contract, not only the survivors the round set out to kill, and report any that fall back to a command-shape kill.
- Why: On #7970, R1 (count a missing `campaign_revision` as 0 at expected 0) died by answer on both legs of c43116f's contract. Fix round 2 moved every publish fixture to campaign 4 and config 5, and on b0548487ec R1 died only on the nightly command log, so the round removed a pin it did not mean to remove.
- Source: #7970
