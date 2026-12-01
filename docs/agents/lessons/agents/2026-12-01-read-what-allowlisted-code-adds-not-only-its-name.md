# Read what allowlisted code adds, not only its name

- Lesson: When a light-review allowlist sends a folder's code to the bots, read the text each PR adds to that code for requests, the session, stored data, the environment and raw HTML, and send the PR to the strict review on a hit or when the text cannot be read.
- Why: The kit rule matched file names only, so a new kit file with a neutral name (`SyncBadge.tsx`) that calls `fetch` for payout data would have gone to the bots while the same code named `PayoutBadge.tsx` went to Opus.
- Source: #7344 (Greptile security P2 "Kit risk rule matches names only"; CodeRabbit Minor "Include `outerHTML` in the raw-HTML routing check", so every way of writing raw HTML counts, `outerHTML` and `insertAdjacentHTML` included); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
