# The beta profile points at a host with no service

- Lesson: The beta API host has no service attached: the platform fallback header is set, the body is 404 Application not found, and `/health` is 404.
- Why: The beta EAS profile (channel beta, Play alpha track, backend account data) points every beta build at that host.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
