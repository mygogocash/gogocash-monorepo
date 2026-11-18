# Read the Depot job's own log (`depot ci logs <job id from the check run's details_url>`) before reasoning from GitHub Actions behaviour

- Lesson: Read the Depot job's own log (`depot ci logs <job id from the check run's details_url>`) before reasoning from GitHub Actions behaviour: on Depot, actions/checkout is Depot's own bash script, a run: step with no shell: is `bash -e {0}`, and Jest prints plain PASS/FAIL headers.
- Why: I nearly took the stock checkout's RUNNER_TEMP assert as proof for Depot, and the job log showed that Depot replaces that action (#6699 review).
- Source: #6699 ([6699-527c259])
