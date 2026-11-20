# Prove CI specs make no outbound network calls using localhost-only sandbox-exec

- Lesson: Prove CI specs are offline by running them under `sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))'` alongside a positive control that `https.get` fails with `EPERM`.
- Why: On #6814, all 41 module CI suites passed 1,540 of 1,540 under the sandbox while the `https.get` control failed with `EPERM`.
- Source: #6814 (6814-efa804f). See also [to-prove-build-step-downloads-nothing-run-it-under](../CI/2026-11-18-to-prove-build-step-downloads-nothing-run-it-under.md).
