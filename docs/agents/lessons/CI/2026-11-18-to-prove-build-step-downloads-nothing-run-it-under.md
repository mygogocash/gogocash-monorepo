# To prove a build step downloads nothing

- Lesson: To prove a build step downloads nothing, run it under `sandbox-exec -p '(version 1)(allow default)(deny network*)'`, after a positive control (a local TCP connect must fail with EPERM inside the sandbox).
- Why: A proxy pointed at a dead port does not stop a direct connection.
- Source: #6747 ([6747-906087d-r2])
