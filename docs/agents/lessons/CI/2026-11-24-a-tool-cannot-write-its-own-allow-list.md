# Allow only real paths inside the checkout

- Lesson: Deny proc, sys, dev, RUNNER_TEMP, the credential folder, the SDK child HOME and the federation cache first, then allow only a real path inside the checkout. Do not deny the runner HOME as a prefix.
- Why: On Depot the checkout lives under the runner HOME, so a HOME prefix deny refuses every Read. The test a checkout that lives under the runner home can read its own files fails if that prefix returns.
- Source: #6969
