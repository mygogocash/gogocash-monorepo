# Take review-route rules from main by default

- Lesson: A script that decides how strictly a PR is reviewed reads its rules from `origin/main` unless told otherwise, and a test proves it by committing one rule the working tree lacks; reading the working tree is an explicit opt-in for local checks.
- Why: Run in a PR branch's checkout without `--ref`, the route read that branch's `.coderabbit.yaml`, so a PR could drop the Opus path rule that covers its own files; the old test passed whichever source the rules came from.
- Source: #7344 (CodeRabbit review of review-route.mjs)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
