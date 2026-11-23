# A line-based workflow test needs a digest of the whole file

- Lesson: When a contract test reads a security-critical workflow file line by line, also pin the sha256 of the whole file in that test. Keep the named line tests, because they say what must hold and why. Do not rely on a list of YAML forms or shell words to refuse.
- Why: In #6969 an independent pre-push review kept all twelve line tests green while it gave `prepare` the `id-token` grant, added a trigger and made every script run a file from the checkout. It used `? key` lines, quoted keys with escapes and a job written on one line. One more `paid=on` line in the gate overrode the off switch the same way, and an added `env` line would have printed the token request credential.
- Source: #6969 (round 3 pre-push review), 24 Nov 2026
