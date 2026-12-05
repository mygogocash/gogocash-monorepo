# The upstream gitleaks JWT rule misses a token followed by `<`, `)`, a comma or a full stop

- Lesson: the built-in `jwt` rule in gitleaks 8.30.1 ends a token only at a quote, `|`, whitespace, a backtick, `;` or the end of the line. A signed JWT written as `<token>…</token>`, `call(…)`, `[…, x]` or at the end of a sentence passes the scan. `gogocash-jwt-any-ending` in `.gitleaks.toml` reports exactly those other endings. It leaves out `&`, because `gogocash-jwt-in-url` already reports `token=` and `jwt=` query values and the 13 baselined findings would show twice. When you add a secret rule, probe it over full history first (`gitleaks git --log-opts=--all` with only the new rule) so it adds no new baseline entries, and re-pin `config_sha256` in `.gitleaks-baseline-metadata.json`.
- Why: on 5 Dec 2026 a probe of the full main history found 0 hits for the new rule and 13 duplicate hits when `&` was included. The same gap class was already known for Google keys (#7352).
- Source: #7744
