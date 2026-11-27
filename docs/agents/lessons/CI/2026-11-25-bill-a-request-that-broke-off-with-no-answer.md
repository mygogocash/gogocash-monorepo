# Bill a request that broke off with no answer

- Lesson: Count the retries the harness reports. A failure with an HTTP status was refused and is not billed. One with no status broke off: bill it at the worst case of one request, and bound how often the harness may try again.
- Why: The cost the CLI reports holds only the requests that ended. A stream that broke after it began was sent again, and the first request was left out of the report although the API may have billed it. The CLI tries ten times by default.
- Source: the CI reviewer v2 build, the successor of #6969: review round 1 of 25 Nov 2026 (Mythos on 3e5aaa4470), finding M2
