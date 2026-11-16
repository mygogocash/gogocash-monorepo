# Read the verdict file before re-running a review

- Lesson: Before you re-run a review that was cancelled or stopped, read its verdict file. If the verdict is complete, use it instead of starting again.
- Why: On 16 Nov, reviews cancelled at the Claude limit had sometimes already written a full verdict, and running them again would have spent the Claude window twice.
- Source: #6655 (this PR), 16 Nov
