# Read only failed or inconclusive rows of CodeRabbit's pre-merge checks

- Lesson: A gate that reads CodeRabbit's custom pre-merge checks table must act only on rows marked failed, error, warning or inconclusive, never on the check's name being present.
- Why: The custom checks report "Passed" when they do not apply (a money check on a docs PR), so reading every row as a signal would send every PR to the Opus review.
- Source: #7344 (bots-verdict.mjs preMergeFindings; seen on the #7342 walkthrough)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
