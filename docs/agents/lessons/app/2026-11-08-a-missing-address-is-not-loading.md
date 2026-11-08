# A read with no address is not "loading": pass the address read's own status

- Lesson: When a hook can only read once another read has given it an address (Quest's board and rank wait for the window from `useQuestWindow`), hand it that read's status and retry (`windowRead` in `src/quest/questRankResource.ts`) so a failed read shows "error" with a retry that asks for the address again, and an answer with nothing shows its own honest state (`no-quest`); test it with the real hooks against a fake API, not a whole-hook mock.
- Why: `useQuestLeaderboard` and `useMyQuestRank` returned "loading" whenever the window was missing, so an offline open, an API outage or a month with no open quest left the board blank with no Try again for ever, and the render test missed it because it mocked the leaderboard hook whole.
- Source: #5850 review round 1 (M1)
