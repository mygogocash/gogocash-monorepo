# A spend ledger needs a writer that runs whatever happened to the paid job

- Lesson: When the only record of spend is a comment that a later job posts, that job must also start after a cancel or a time limit of the paid job (`if: always()`, with a step that needs no checkout), post a fixed bare line counted at the maximum when the paid job left no word, and try a failed comment again before it gives up. Accept the over-count this brings, a run cancelled while it waited, as the price of never hiding spend.
- Why: The post job of the CI reviewer ran only under `!cancelled()` and only on a word of the review job. A run cancelled during the model call, a review job at its 30 minutes and a lost machine left no ledger line, and one failed `gh pr comment` lost the cost as well.
- Source: #7008 round 3, item B4 of the orchestrator's addendum (25 Nov 2026)
