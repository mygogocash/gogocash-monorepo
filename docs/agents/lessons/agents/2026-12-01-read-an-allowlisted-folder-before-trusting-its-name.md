# Read an allowlisted folder before trusting its name

- Lesson: Before a folder goes on a light-review allowlist, read what it holds and list the files that are not what the name says; route them, and new files whose names say the same, to the strict review.
- Why: The "UI kit" folders on the bots-only list also held a secret shown once, a member lookup, a problem report sender, the sign-in and refusal error lines, a payout card and the code that hides and animates amounts.
- Source: #7344 (Greptile Security P2 "UI code skips strict review" and the coordinator's call to keep the pure kit on the list)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
