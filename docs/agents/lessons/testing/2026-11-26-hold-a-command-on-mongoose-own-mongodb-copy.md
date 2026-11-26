# Hold a command on mongoose's own mongodb copy

- Lesson: To prove a driver-order flake on a recorded spec, wrap `Connection.prototype.command` on mongoose's own `mongodb` copy. Resolve `node_modules/mongodb` from mongoose's folder, not from the repo root, or you wrap a different module than the one mongoose calls.
- Why: #7046's review held the suspect read after its checkout only when the wrapper sat on mongoose's copy.
- Source: #7046 (`notes/reviews/7046-2fa65f1.md`)
