# Upstream gitleaks key rules only match a key followed by a quote, whitespace, `;` or the end of the line

- Lesson: Before trusting an upstream gitleaks rule (`gcp-api-key`, `jwt`) to catch a credential, probe it with the pinned binary on synthetic values in each place the value can sit: a URL before `&`, a call argument before `)`, a list before `,`, an XML value before `<`. Those rules end the token at a quote, a backtick, whitespace or `;`, so a working key in any of those places passes the pre-commit hook and CI. Add a project rule without that ending, mute a public client config with `targetRules` and its exact path, and baseline the historical duplicates the new rule finds under its own rule id.
- Why: A real-shaped Google API key in a Maps URL passed `gitleaks dir` and `gitleaks git` on main (#7346 binding review L4). The same gap let session JWTs into `apps/app/evidence/` in July (#2819).
- Source: #7346 binding review L4, fixed by the gogocash-google-api-key rule (#7352)
