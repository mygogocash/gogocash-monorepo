# A changed file can be named like a flag of the tool that reads the list

- Lesson: Before passing changed paths to a tool as arguments, refuse the whole list when any path starts with a dash, and start the tool only after that check. Test with the real tool and a real repository, not with a stub that returns the answer.
- Why: Git lists names in byte order, so a root file named --repo comes first. main's risk-tier.mjs then ended its file list there and took the next path as the option's value, so a founder-locked withdraw file read as tier low and got a paid review. The test the real risk-tier is never asked about a file named like one of its options fails if the refusal goes.
- Source: #6969 (round 4, finding M2 of the review at c92c711), 24 Nov 2026
