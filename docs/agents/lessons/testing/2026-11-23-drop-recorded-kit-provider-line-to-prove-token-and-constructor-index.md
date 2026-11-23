# Drop a recorded kit new provider line once to confirm the token and constructor index

- Lesson: To prove a recorded kit's new provider line is needed, drop it and run one recorded suite; Nest's error names both the missing token and its constructor index.
- Why: In the #6877 review, dropping the provider failed 125 of 125 steps in 20 seconds and confirmed `AdminCuratedListsPort at index [14]`.
- Source: #6877 (6877-04c79d6.md), 23 Nov 2026
