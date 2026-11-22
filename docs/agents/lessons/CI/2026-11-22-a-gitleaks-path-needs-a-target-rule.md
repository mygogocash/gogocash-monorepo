# A gitleaks path allowlist needs a target rule

- Lesson: A path in the global gitleaks allowlist, the one with no `targetRules`, silences every rule for that path. Put a fixture folder in its own allowlist with `targetRules` set to the one rule that misfires, and anchor the path at `^` with `[^/]+` so it cannot match a nested folder.
- Why: The provisional-score recordings tripped `generic-api-key` because the field is named `event_key`. The first allowlist had no `targetRules`, so every other rule was mute for those files and for any path that merely ended in the same folder name.
- Source: #6905
