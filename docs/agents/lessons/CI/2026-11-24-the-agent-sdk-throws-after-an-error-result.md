# The Agent SDK throws after it yields an error result

- Lesson: Read an Agent SDK stream so that the last result message survives a throw. Take the cost and the subtype from that result, and bill a cap only when no cost is readable. Test the mapping with a stream that yields a result and then throws, once for each subtype.
- Why: claude-agent-sdk 0.3.325 yields the result and then throws Claude Code returned an error result. A reader that kept only its return value lost both, so a budget stop, a turn stop and an API error were all posted as NO VERDICT (error: error) at 5.00 USD: a 9.60 USD overrun was recorded as 5.00, and a 0.01 USD error as 5.00. The older test passed because its stream ended without a throw.
- Source: #6969 (round 4, finding M3 of the review at c92c711), 24 Nov 2026
