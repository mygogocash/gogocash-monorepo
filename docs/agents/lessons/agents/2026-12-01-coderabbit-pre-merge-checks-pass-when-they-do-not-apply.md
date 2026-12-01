# Judge a CodeRabbit pre-merge check by its status cell, and pass only an exact Passed

- Lesson: A gate that reads CodeRabbit's custom pre-merge checks table must find the check by its name cell, then treat the row as passed only when the whole status cell says Passed (as text or as an image whose alt text is Passed). Any other status, such as Warning, Inconclusive, Error, Not Passed or a word not seen before, is not passed. The check's name being present is never a signal by itself.
- Why: The custom checks report "Passed" when they do not apply (a money check on a docs PR), so reading every row as a signal would send every PR to the Opus review.
- Source: #7344 (bots-verdict.mjs preMergeFindings; seen on the #7342 walkthrough); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
