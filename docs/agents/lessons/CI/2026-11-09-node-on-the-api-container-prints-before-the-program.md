# Node on the API container prints before the program

- Lesson: Filter container node output locally: strip carriage returns, then drop lines that start with [PostHog], and smoke one command before a batch.
- Why: On 9 Nov 2026 node in the production api and worker containers printed two [PostHogTracing] / [PostHogLogs] lines on stdout before program output, so a pipe to jq failed with Invalid numeric literal.
- Source: #5611
