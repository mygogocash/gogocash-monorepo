# Keep every added line of a GitHub patch

- Lesson: When code reads the lines a PR adds from GitHub's `patch` field, keep every line that starts with `+`. That field holds only `@@` hunks and never a `+++ b/file` header, so a filter that drops `+++` lines drops only real added lines whose own text starts with `++`. If a header could ever appear, route the text to the strict review instead of dropping it.
- Why: On #7344 at 305d6c98, `addedText` dropped `+++` lines. An SVG that added `++<script>…</script>`, or kit code that added `++i, fetch(…localStorage…)`, reached every route check without that line, and the PR went to the bots.
- Source: #7344 (Greptile security P1 "Prefix a line with `++` to dodge routing" on 305d6c98); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md).
