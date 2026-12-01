# Check a small-model gate again in the merge script

- Lesson: When a cheap agent reports a gate result that allows a merge, make the merge script run the gate's own check again on the exact head and merge only on its PASS; a prose step telling the main session to check is not a control.
- Why: The bots gate agent copies a verdict line, and WAIT prints the same head as PASS, so one misread line plus a skipped manual check could merge a PR no reviewer passed. `closeout.sh --reviewer bots` now runs `bots-verdict.mjs` itself.
- Source: #7344 (Greptile Security P2 "Bots PASS enforced by prose")

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
