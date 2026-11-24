# A pre-spend refusal must not use the redacted post

- Lesson: A refusal made before any spend uses its own line, NO VERDICT (secret shape in diff), with post skip and exit 0. Do not reuse the post-spend redacted path.
- Why: The ledger bills an unparsable redacted comment at the cap, so each refused retry becomes spend that never happened, on every account.
- Source: #6969
