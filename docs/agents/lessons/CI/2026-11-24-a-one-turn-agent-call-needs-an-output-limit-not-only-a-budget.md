# A one-turn Agent SDK call needs an output limit, not only a budget

- Lesson: To bound the cost of one request through the Claude Agent SDK, set `CLAUDE_CODE_MAX_OUTPUT_TOKENS` in the environment handed to the SDK and cap the input size. For a one-turn call also set `DISABLE_PROMPT_CACHING=1`. Do not rely on `maxBudgetUsd` alone.
- Why: `maxBudgetUsd` is checked between requests, so it cannot stop a request midway. One turn can be several requests: see the lesson of 25 Nov 2026, "One agent turn is not one model request". The SDK (0.3.325) has no option for the output limit of a request: the limit is the variable the CLI reads. Prompt caching is on by default, and a cache write costs 1.25 times the input price, which one turn never earns back.
- Source: the CI reviewer v2 build of 24 Nov 2026, the successor of #6969 (slice 3, decision 3; read in the SDK's sdk.d.ts and the Claude Code env-vars page)
