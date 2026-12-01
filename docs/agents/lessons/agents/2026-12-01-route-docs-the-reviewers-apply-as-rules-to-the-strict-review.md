# Route docs the reviewers apply as rules to the strict review

- Lesson: When a review router lets docs ride a light review, check which docs the review config and the founder's rules name as rules or as needing the founder's go. Here that is the signed money rule `docs/migration/money-rule.md` and the member legal text in `docs/legal/**`. Send those docs to the strict review the way agent config goes, because a docs-only PR is never read for words.
- Why: On #7344 at 44556e20, a PR that changed only `docs/migration/money-rule.md` or a file under `docs/legal/` went to the bots. Yet `.coderabbit.yaml` applies the money rule to every money path, so a quiet rewrite of "cut toward zero, never round" would have changed how every later money PR is judged.
- Source: #7344 (Greptile security P2 "Rule docs ride bots path" on 44556e20; follow-up #7364 folded in); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md).
